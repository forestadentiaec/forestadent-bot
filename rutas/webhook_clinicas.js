const express = require('express');
const router = express.Router();
const {
    Clinica,
    PacienteClinica,
    obtenerSiguienteNumeroPaciente
} = require('../modelos/BaseDatos');
const {
    obtenerAhoraEcuador,
    formatearFechaBonita,
    obtenerDisponibilidadClinica,
    agendarCitaPendiente
} = require('../utilidades/agenda');
const {
    MODELOS_CHAT_ECONOMICOS,
    obtenerEstadoCuentaNormalizado,
    consumirCreditoIA
} = require('../utilidades/creditos');

const VERIFY_TOKEN_CLINICAS = process.env.WEBHOOK_CLINICAS_VERIFY_TOKEN || process.env.VERIFY_TOKEN || 'foresta_clinicas_2026';

// Caché liviana en RAM contra duplicados de Meta y buffer anti-ráfaga (3.5s)
const idsProcesados = new Map();
const bufferRafaga = new Map();

function yaProcesado(msgId) {
    if (!msgId) return false;
    const ahora = Date.now();
    if (idsProcesados.size > 800) {
        for (const [k, exp] of idsProcesados.entries()) {
            if (exp < ahora) idsProcesados.delete(k);
        }
    }
    if (idsProcesados.has(msgId)) return true;
    idsProcesados.set(msgId, ahora + 5 * 60 * 1000);
    return false;
}

function esSaludoSimple(texto) {
    const limpio = String(texto || '').trim().toLowerCase().replace(/[¡!¿?.,]/g, '');
    return /^(hola|holi|buenos dias|buenos días|buenas tardes|buenas noches|buenas|hey|hi|hello|saludos|que tal|qué tal)$/.test(limpio);
}

async function enviarMensajeWhatsAppClinica(clinica, telefonoDestino, texto) {
    if (!clinica.whatsapp_api_phone_id || !clinica.whatsapp_api_token || !telefonoDestino) return;
    try {
        await fetch(`https://graph.facebook.com/v25.0/${clinica.whatsapp_api_phone_id}/messages`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${clinica.whatsapp_api_token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: telefonoDestino,
                type: 'text',
                text: { body: String(texto || '').substring(0, 3800) }
            })
        });
    } catch (e) {
        console.error('⚠️ Error enviando WA API clínica:', e.message);
    }
}

async function llamarGeminiEconomico(prompt, apiKey) {
    if (!apiKey) return null;
    for (const modelo of MODELOS_CHAT_ECONOMICOS) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${apiKey}`;
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
            });
            const data = await response.json();
            const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (!data.error && txt) return txt.trim();
        } catch (e) {
            continue;
        }
    }
    return null;
}

function textoDisponibilidadCorto(disponibilidad) {
    if (!disponibilidad?.dias?.length) return 'Sin cupos próximos libres.';
    const out = [];
    for (const dia of disponibilidad.dias.slice(0, 7)) {
        for (const doc of dia.doctores) {
            const horas = doc.cupos.slice(0, 6).map(c => c.hora_inicio).join(', ');
            out.push(`- ${dia.fecha} (${dia.etiqueta}) | ${doc.nombre} (${doc.sillon}) | id:${doc.doctor_id} | Libres: ${horas}`);
        }
    }
    return out.join('\n');
}

async function procesarConsultaWhatsApp({ clinica, telefono, nombrePerfil, textoUnido, baseUrl }) {
    try {
        const urlAgenda = `${baseUrl}/c/${clinica.slug}`;

        // 1. Buscar o crear paciente en la clínica
        let pac = await PacienteClinica.findOne({ clinica_id: clinica._id, telefono });
        if (!pac) {
            const numPac = await obtenerSiguienteNumeroPaciente(clinica._id);
            pac = await new PacienteClinica({
                clinica_id: clinica._id,
                clinica_slug: clinica.slug,
                numero_paciente: numPac,
                nombre: nombrePerfil || `Paciente ${telefono.slice(-4)}`,
                telefono,
                canal: 'whatsapp_api',
                motivo: textoUnido.substring(0, 180),
                estado: 'nuevo',
                mensajes: []
            }).save();
        }

        // 2. Saludo simple = 0 créditos IA
        if (esSaludoSimple(textoUnido)) {
            const saludo = `${clinica.mensaje_bienvenida || `¡Hola! Bienvenido a ${clinica.nombre}.`}\n\n📅 También puedes ver horarios disponibles y reservar directo aquí:\n${urlAgenda}`;
            pac.mensajes.push(
                { rol: 'usuario', texto: textoUnido, fecha: new Date() },
                { rol: 'asistente', texto: saludo, fecha: new Date() }
            );
            if (pac.mensajes.length > 40) pac.mensajes = pac.mensajes.slice(-40);
            pac.ultima_interaccion = new Date();
            await pac.save();
            await enviarMensajeWhatsAppClinica(clinica, telefono, saludo);
            return;
        }

        // 3. Verificar y descontar 1 crédito IA
        const consumo = await consumirCreditoIA(clinica);
        if (!consumo.permitido) {
            const respFallback = `Gracias por escribir a *${clinica.nombre}*. Puedes revisar nuestros horarios y agendar directamente aquí:\n${urlAgenda}`;
            await enviarMensajeWhatsAppClinica(clinica, telefono, respFallback);
            return;
        }

        const disponibilidad = await obtenerDisponibilidadClinica(clinica, 7);
        const ahoraEC = obtenerAhoraEcuador();
        const historialTxt = (pac.mensajes || []).slice(-6)
            .map(m => `${m.rol === 'usuario' ? 'P' : 'A'}: ${m.texto}`)
            .join('\n');

        const prompt = `Asistente WhatsApp de "${clinica.nombre}" (${clinica.ciudad || 'Ecuador'}).
Responsable: ${clinica.responsable || clinica.nombre}. Dirección: ${clinica.direccion || 'Consultar'}. Horarios: ${clinica.horarios || 'L-V'}.
Servicios: ${clinica.servicios || 'Ortodoncia'}.
Notas doctor: ${clinica.instrucciones_ia || 'Cálido, breve y profesional.'}
Hoy Ecuador: ${ahoraEC.fechaStr} (${formatearFechaBonita(ahoraEC.fechaStr)}) ${ahoraEC.horaStr}.
CUPOS LIBRES (7 DÍAS):
${textoDisponibilidadCorto(disponibilidad)}
REGLAS:
1) Español cordial para WhatsApp, máximo 4 líneas, sin inventar precios ni diagnósticos.
2) Si quiere agendar, ofrece cupos de la lista o comparte: ${urlAgenda}
3) Solo si confirma fecha y hora exacta de la lista, añade al final: [[AGENDAR|DOCTOR_ID|YYYY-MM-DD|HH:MM|MOTIVO_CORTO]]
Paciente: ${pac.nombre}
Chat previo:
${historialTxt}
Mensaje nuevo: ${textoUnido}`;

        let respuestaIA = await llamarGeminiEconomico(prompt, consumo.apiKey);
        if (!respuestaIA) {
            respuestaIA = `Gracias por escribir a *${clinica.nombre}*. Puedes elegir tu horario libre aquí: ${urlAgenda}`;
        }

        const regexAgendar = /\[\[AGENDAR\|([^|\]]+)\|(\d{4}-\d{2}-\d{2})\|(\d{1,2}:\d{2})\|([^\]]*)\]\]/i;
        const matchAg = respuestaIA.match(regexAgendar);
        if (matchAg) {
            respuestaIA = respuestaIA.replace(regexAgendar, '').trim();
            const [, docIdCmd, fechaCmd, horaCmd, motivoCmd] = matchAg;
            const resAg = await agendarCitaPendiente({
                clinica,
                doctorId: docIdCmd.trim(),
                pacienteId: pac._id,
                pacienteNombre: pac.nombre,
                pacienteTelefono: pac.telefono,
                fecha: fechaCmd.trim(),
                horaInicio: horaCmd.trim(),
                motivo: (motivoCmd || 'Valoración inicial').trim(),
                origen: 'whatsapp_api'
            });
            if (resAg.ok) {
                const fb = formatearFechaBonita(resAg.cita.fecha);
                if (!respuestaIA) respuestaIA = `✅ ¡Listo! Reservé tu cita con *${resAg.doctor.nombre}* el *${fb}* a las *${resAg.cita.hora_inicio}* (pendiente de confirmación).`;
            } else {
                respuestaIA += `\n\n⚠️ ${resAg.error}`;
            }
        }

        pac.motivo = textoUnido.substring(0, 180);
        pac.resumen_ia = respuestaIA.substring(0, 200);
        pac.mensajes.push(
            { rol: 'usuario', texto: textoUnido, fecha: new Date() },
            { rol: 'asistente', texto: respuestaIA, fecha: new Date() }
        );
        if (pac.mensajes.length > 40) pac.mensajes = pac.mensajes.slice(-40);
        pac.ultima_interaccion = new Date();
        await pac.save();

        await enviarMensajeWhatsAppClinica(clinica, telefono, respuestaIA);
    } catch (e) {
        console.error('❌ Error procesando WhatsApp clínica:', e);
    }
}

// ==========================================
// 1. VERIFICACIÓN WEBHOOK META (GET /webhook/clinicas)
// ==========================================
router.get('/webhook/clinicas', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && token === VERIFY_TOKEN_CLINICAS) {
        return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
});

// ==========================================
// 2. RECEPCIÓN MULTI-TENANT (POST /webhook/clinicas)
// ==========================================
router.post('/webhook/clinicas', (req, res) => {
    res.sendStatus(200); // Responder inmediatamente a Meta para evitar reintentos

    (async () => {
        try {
            const value = req.body?.entry?.[0]?.changes?.[0]?.value;
            const phoneNumberId = value?.metadata?.phone_number_id;
            const message = value?.messages?.[0];
            if (!phoneNumberId || !message) return;
            if (yaProcesado(message.id)) return;

            const clinica = await Clinica.findOne({
                whatsapp_api_phone_id: String(phoneNumberId),
                whatsapp_api_activo: true,
                'modulos_erp.whatsapp_api': true
            }).lean();

            if (!clinica || obtenerEstadoCuentaNormalizado(clinica) !== 'activo') return;

            const telefono = String(message.from || '').replace(/\D/g, '');
            if (!telefono) return;

            const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
            const baseUrl = `${proto}://${req.get('host')}`;

            if (message.type !== 'text') {
                await enviarMensajeWhatsAppClinica(
                    clinica,
                    telefono,
                    `¡Hola! Por ahora puedo atender mensajes de texto. Escríbeme tu consulta o agenda directamente aquí:\n${baseUrl}/c/${clinica.slug}`
                );
                return;
            }

            const texto = String(message.text?.body || '').trim();
            if (!texto) return;
            const nombrePerfil = value?.contacts?.[0]?.profile?.name || '';

            // Pausa anti-ráfaga de 3.5 segundos por paciente
            const clave = `${clinica._id}:${telefono}`;
            const actual = bufferRafaga.get(clave);
            if (actual) {
                clearTimeout(actual.timer);
                actual.textos.push(texto);
            }
            const textos = actual ? actual.textos : [texto];

            const timer = setTimeout(() => {
                bufferRafaga.delete(clave);
                procesarConsultaWhatsApp({
                    clinica,
                    telefono,
                    nombrePerfil,
                    textoUnido: textos.join('\n'),
                    baseUrl
                });
            }, 3500);

            bufferRafaga.set(clave, { textos, timer });
        } catch (e) {
            console.error('❌ Error webhook multi-tenant clínicas:', e);
        }
    })();
});

module.exports = router;