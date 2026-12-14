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
    asegurarDoctorPrincipal,
    obtenerDisponibilidadClinica,
    agendarCitaPendiente
} = require('../utilidades/agenda');
const {
    MODELOS_CHAT_ECONOMICOS,
    obtenerEstadoCuentaNormalizado,
    consumirCreditoIA
} = require('../utilidades/creditos');

function normalizarTelefonoEC(tel) {
    let limpio = String(tel || '').replace(/\D/g, '');
    if (limpio.startsWith('09') && limpio.length === 10) limpio = '593' + limpio.substring(1);
    return limpio;
}

function construirTextoDisponibilidadIA(disponibilidad) {
    if (!disponibilidad?.dias?.length) {
        return 'Sin cupos libres próximos. Invita a escribir por WhatsApp.';
    }
    const lineas = [];
    for (const dia of disponibilidad.dias.slice(0, 7)) {
        for (const doc of dia.doctores) {
            const horas = doc.cupos.slice(0, 8).map(c => c.hora_inicio).join(', ');
            lineas.push(`- ${dia.fecha} (${dia.etiqueta}) | ${doc.nombre} (${doc.sillon}) | id:${doc.doctor_id} | Libres: ${horas}`);
        }
    }
    return lineas.join('\n');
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

// ==========================================
// 1. PÁGINA PÚBLICA (/c/:slug)
// ==========================================
router.get('/c/:slug', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug }).lean();
        const estado = obtenerEstadoCuentaNormalizado(clinica);

        if (!clinica || estado === 'bloqueado') {
            return res.status(404).send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>No disponible</title><script src="https://cdn.tailwindcss.com"></script></head><body class="bg-slate-950 min-h-screen flex items-center justify-center p-4 text-center"><div class="bg-white rounded-3xl p-8 max-w-md w-full shadow-2xl border-t-8 border-[#C5A059]"><p class="text-4xl mb-3">🏥</p><h1 class="text-xl font-extrabold text-slate-900">Enlace no disponible</h1><p class="text-xs text-slate-500 mt-2">Este consultorio no se encuentra activo en este momento.</p><a href="/" class="inline-block mt-6 bg-[#0B1120] text-[#C5A059] text-xs font-extrabold uppercase px-5 py-3 rounded-xl">Ir a Forestadent Ecuador</a></div></body></html>`);
        }

        if (estado === 'solo_lectura') {
            return res.status(200).send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${clinica.nombre}</title><script src="https://cdn.tailwindcss.com"></script></head><body class="bg-slate-100 min-h-screen flex items-center justify-center p-4 text-center"><div class="bg-white rounded-3xl p-8 max-w-md w-full shadow-xl border border-slate-200"><p class="text-4xl mb-3">📅</p><h1 class="text-lg font-extrabold text-slate-900">${clinica.nombre}</h1><p class="text-xs text-slate-500 mt-2 leading-relaxed">Nuestra agenda en línea está pausada temporalmente. Escríbenos directo por WhatsApp para coordinar tu cita.</p>${clinica.telefono_whatsapp ? `<a href="https://wa.me/${clinica.telefono_whatsapp}" target="_blank" class="inline-block mt-5 bg-emerald-600 text-white text-xs font-extrabold px-5 py-3 rounded-xl">📲 Escribir a WhatsApp</a>` : ''}</div></body></html>`);
        }

        const todosDoctores = await asegurarDoctorPrincipal(clinica);
        const doctoresActivos = todosDoctores
            .filter(d => d.activo)
            .map(d => ({
                id: String(d._id),
                nombre: d.nombre,
                especialidad: d.especialidad || 'Ortodoncia',
                sillon: d.sillon || 'Sillón 1',
                duracion_cita_min: d.duracion_cita_min || 45
            }));

        const listaServicios = String(clinica.servicios || '').split(',').map(s => s.trim()).filter(Boolean);

        res.render('clinica_publica', {
            clinica,
            listaServicios: listaServicios.length ? listaServicios : ['Valoración de Ortodoncia', 'Brackets Autoligado', 'Alineadores Invisibles'],
            doctores: doctoresActivos
        });
    } catch (error) {
        console.error('❌ Error renderizando /c/:slug:', error);
        res.status(500).send('Error cargando la página del consultorio.');
    }
});

// ==========================================
// 2. DISPONIBILIDAD EN VIVO (21 DÍAS, 0 CRÉDITOS IA)
// ==========================================
router.get('/api/c/:slug/disponibilidad', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug }).lean();
        if (!clinica || obtenerEstadoCuentaNormalizado(clinica) !== 'activo') {
            return res.status(403).json({ ok: false, error: 'Agenda no disponible temporalmente.' });
        }
        const dias = Math.max(1, Math.min(30, Number(req.query.dias || 21)));
        const doctorIdFiltro = (req.query.doctor_id || '').trim() || null;
        const disponibilidad = await obtenerDisponibilidadClinica(clinica, dias, doctorIdFiltro);
        res.json({ ok: true, disponibilidad });
    } catch (error) {
        console.error('❌ Error disponibilidad:', error);
        res.status(500).json({ ok: false, error: 'No se pudo consultar la agenda.' });
    }
});

// ==========================================
// 3. REGISTRO DE PACIENTE (ASIGNA N° CORRELATIVO AUTOMÁTICO)
// ==========================================
router.post('/api/c/:slug/registro', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug }).lean();
        if (!clinica || obtenerEstadoCuentaNormalizado(clinica) !== 'activo') {
            return res.status(403).json({ ok: false, error: 'Consultorio no disponible.' });
        }

        const nombre = String(req.body.nombre || '').trim();
        const telefono = normalizarTelefonoEC(req.body.telefono);
        const motivo = String(req.body.motivo || '').trim();
        if (nombre.length < 2) return res.status(400).json({ ok: false, error: 'Ingresa tu nombre completo.' });
        if (telefono.length < 7) return res.status(400).json({ ok: false, error: 'Ingresa un WhatsApp válido.' });

        let pac = await PacienteClinica.findOne({ clinica_id: clinica._id, telefono });
        if (pac) {
            pac.nombre = nombre;
            if (motivo) pac.motivo = motivo;
            if (!pac.numero_paciente) pac.numero_paciente = await obtenerSiguienteNumeroPaciente(clinica._id);
            pac.ultima_interaccion = new Date();
            await pac.save();
        } else {
            const numPac = await obtenerSiguienteNumeroPaciente(clinica._id);
            pac = await new PacienteClinica({
                clinica_id: clinica._id,
                clinica_slug: clinica.slug,
                numero_paciente: numPac,
                nombre,
                telefono,
                canal: 'web_ia',
                motivo: motivo || 'Consulta web',
                estado: 'nuevo',
                mensajes: [],
                ultima_interaccion: new Date()
            }).save();
        }

        res.json({ ok: true, paciente: { id: String(pac._id), nombre: pac.nombre, telefono: pac.telefono } });
    } catch (error) {
        console.error('❌ Error registrando paciente:', error);
        res.status(500).json({ ok: false, error: 'No se pudo registrar tu acceso.' });
    }
});

// ==========================================
// 4. RESERVA DIRECTA 1-CLIC (0 CRÉDITOS IA)
// ==========================================
router.post('/api/c/:slug/agendar', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug }).lean();
        if (!clinica || obtenerEstadoCuentaNormalizado(clinica) !== 'activo') {
            return res.status(403).json({ ok: false, error: 'La agenda en línea está pausada temporalmente.' });
        }

        const pacienteReq = req.body.paciente || {};
        const telefono = normalizarTelefonoEC(pacienteReq.telefono || req.body.telefono);
        const nombre = String(pacienteReq.nombre || req.body.nombre || '').trim();
        const fecha = String(req.body.fecha || '').trim();
        const horaInicio = String(req.body.hora_inicio || '').trim();
        const doctorId = String(req.body.doctor_id || '').trim();
        const motivo = String(req.body.motivo || 'Valoración inicial').trim();

        if (!nombre || telefono.length < 7) {
            return res.status(400).json({ ok: false, error: 'Primero regístrate con tu nombre y WhatsApp.' });
        }

        let pac = pacienteReq.id
            ? await PacienteClinica.findOne({ _id: pacienteReq.id, clinica_id: clinica._id })
            : await PacienteClinica.findOne({ clinica_id: clinica._id, telefono });

        if (!pac) {
            const numPac = await obtenerSiguienteNumeroPaciente(clinica._id);
            pac = await new PacienteClinica({
                clinica_id: clinica._id,
                clinica_slug: clinica.slug,
                numero_paciente: numPac,
                nombre, telefono, canal: 'web_ia', motivo, estado: 'agendado'
            }).save();
        }

        const resultado = await agendarCitaPendiente({
            clinica, doctorId, pacienteId: pac._id,
            pacienteNombre: pac.nombre, pacienteTelefono: pac.telefono,
            fecha, horaInicio, motivo, origen: 'web_ia'
        });
        if (!resultado.ok) return res.status(409).json({ ok: false, error: resultado.error });

        const fechaBonita = formatearFechaBonita(resultado.cita.fecha);
        const mensajeConfirmacion = `📅 ¡Listo, **${pac.nombre}**! Tu espacio quedó reservado (**pendiente de confirmación**):\n\n• **Especialista:** ${resultado.doctor.nombre} (${resultado.doctor.sillon})\n• **Fecha:** ${fechaBonita} (${resultado.cita.fecha})\n• **Hora:** ${resultado.cita.hora_inicio} – ${resultado.cita.hora_fin} (Ecuador)\n• **Motivo:** ${resultado.cita.motivo}`;

        pac.motivo = resultado.cita.motivo;
        pac.resumen_ia = `Cita: ${fechaBonita} ${resultado.cita.hora_inicio} con ${resultado.doctor.nombre}`;
        pac.mensajes.push(
            { rol: 'usuario', texto: `Reserva directa: ${fechaBonita} ${resultado.cita.hora_inicio} (${resultado.doctor.nombre}).`, fecha: new Date() },
            { rol: 'asistente', texto: mensajeConfirmacion, fecha: new Date() }
        );
        if (pac.mensajes.length > 40) pac.mensajes = pac.mensajes.slice(-40);
        pac.ultima_interaccion = new Date();
        await pac.save();

        res.json({
            ok: true,
            mensaje_confirmacion: mensajeConfirmacion,
            cita: {
                id: String(resultado.cita._id),
                fecha: resultado.cita.fecha,
                fecha_bonita: fechaBonita,
                hora_inicio: resultado.cita.hora_inicio,
                hora_fin: resultado.cita.hora_fin,
                estado: resultado.cita.estado,
                doctor_nombre: resultado.doctor.nombre,
                sillon: resultado.doctor.sillon,
                motivo: resultado.cita.motivo
            }
        });
    } catch (error) {
        console.error('❌ Error agendando cita web:', error);
        res.status(500).json({ ok: false, error: 'Error al reservar la cita.' });
    }
});

// ==========================================
// 5. CHAT IA CON CONTROL DE CRÉDITOS + GEMINI 2.5 FLASH-LITE
// ==========================================
router.post('/api/c/:slug/mensaje', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug }).lean();
        if (!clinica || obtenerEstadoCuentaNormalizado(clinica) !== 'activo') {
            return res.status(403).json({ ok: false, error: 'El asistente está pausado temporalmente.' });
        }

        const mensajeUsuario = String(req.body.mensaje || '').trim();
        const historialReq = Array.isArray(req.body.historial) ? req.body.historial.slice(-6) : [];
        const pacienteReq = req.body.paciente || {};
        if (!mensajeUsuario) return res.status(400).json({ ok: false, error: 'Escribe tu consulta.' });

        const consumo = await consumirCreditoIA(clinica);
        if (!consumo.permitido) {
            return res.json({
                ok: true,
                respuesta: `Gracias por escribir a **${clinica.nombre}**. Puedes elegir tu horario libre directamente en la pestaña **📅 Agenda y Horarios** arriba o escribirnos por WhatsApp.`,
                cita_agendada: null
            });
        }

        const [pac, disponibilidad] = await Promise.all([
            pacienteReq.id
                ? PacienteClinica.findOne({ _id: pacienteReq.id, clinica_id: clinica._id })
                : (pacienteReq.telefono
                    ? PacienteClinica.findOne({ clinica_id: clinica._id, telefono: normalizarTelefonoEC(pacienteReq.telefono) })
                    : Promise.resolve(null)),
            obtenerDisponibilidadClinica(clinica, 7)
        ]);

        const ahoraEC = obtenerAhoraEcuador();
        const historialTxt = historialReq.map(h => `${h.rol === 'usuario' ? 'P' : 'A'}: ${h.texto}`).join('\n');

        const prompt = `Asistente virtual de "${clinica.nombre}" (${clinica.ciudad || 'Ecuador'}).
Responsable: ${clinica.responsable || clinica.nombre}. Dirección: ${clinica.direccion || 'Consultar'}. Horarios: ${clinica.horarios || 'L-V'}.
Servicios: ${clinica.servicios || 'Ortodoncia'}.
Notas doctor: ${clinica.instrucciones_ia || 'Amable, breve y profesional.'}
Hoy Ecuador: ${ahoraEC.fechaStr} (${formatearFechaBonita(ahoraEC.fechaStr)}) ${ahoraEC.horaStr}.
CUPOS LIBRES (7 DÍAS):
${construirTextoDisponibilidadIA(disponibilidad)}
REGLAS:
1) Español cálido, máx 4 líneas, sin inventar precios ni diagnósticos.
2) Ofrece solo horarios de la lista o invita a la pestaña "📅 Agenda y Horarios".
3) Solo si el paciente confirma día y hora exacta de la lista, añade al final: [[AGENDAR|DOCTOR_ID|YYYY-MM-DD|HH:MM|MOTIVO_CORTO]]
Paciente: ${pac ? pac.nombre : (pacienteReq.nombre || 'Paciente')}
Chat previo:
${historialTxt}
Mensaje: ${mensajeUsuario}`;

        let respuestaIA = await llamarGeminiEconomico(prompt, consumo.apiKey);
        if (!respuestaIA) {
            respuestaIA = `Gracias por escribir a **${clinica.nombre}**. Puedes reservar directamente en la pestaña **📅 Agenda y Horarios** arriba o escribirnos por WhatsApp.`;
        }

        let citaAgendada = null;
        const regexAgendar = /\[\[AGENDAR\|([^|\]]+)\|(\d{4}-\d{2}-\d{2})\|(\d{1,2}:\d{2})\|([^\]]*)\]\]/i;
        const matchAg = respuestaIA.match(regexAgendar);

        if (matchAg) {
            respuestaIA = respuestaIA.replace(regexAgendar, '').trim();
            const [, docIdCmd, fechaCmd, horaCmd, motivoCmd] = matchAg;
            if (pac) {
                const resAg = await agendarCitaPendiente({
                    clinica, doctorId: docIdCmd.trim(), pacienteId: pac._id,
                    pacienteNombre: pac.nombre, pacienteTelefono: pac.telefono,
                    fecha: fechaCmd.trim(), horaInicio: horaCmd.trim(),
                    motivo: (motivoCmd || 'Valoración inicial').trim(), origen: 'web_ia'
                });
                if (resAg.ok) {
                    const fechaBonita = formatearFechaBonita(resAg.cita.fecha);
                    citaAgendada = {
                        id: String(resAg.cita._id), fecha: resAg.cita.fecha, fecha_bonita: fechaBonita,
                        hora_inicio: resAg.cita.hora_inicio, hora_fin: resAg.cita.hora_fin,
                        estado: resAg.cita.estado, doctor_nombre: resAg.doctor.nombre,
                        sillon: resAg.doctor.sillon, motivo: resAg.cita.motivo
                    };
                    if (!respuestaIA) respuestaIA = `¡Listo! Reservé tu cita con **${resAg.doctor.nombre}** el **${fechaBonita}** a las **${resAg.cita.hora_inicio}** (pendiente de confirmación).`;
                } else {
                    respuestaIA += `\n\n⚠️ *Nota de agenda:* ${resAg.error}`;
                }
            }
        }

        if (pac) {
            pac.motivo = mensajeUsuario.substring(0, 180);
            pac.resumen_ia = citaAgendada
                ? `Cita: ${citaAgendada.fecha_bonita} ${citaAgendada.hora_inicio} (${citaAgendada.doctor_nombre})`
                : respuestaIA.substring(0, 200);
            pac.mensajes.push(
                { rol: 'usuario', texto: mensajeUsuario, fecha: new Date() },
                { rol: 'asistente', texto: respuestaIA, fecha: new Date() }
            );
            if (pac.mensajes.length > 40) pac.mensajes = pac.mensajes.slice(-40);
            pac.ultima_interaccion = new Date();
            await pac.save();
        }

        res.json({ ok: true, respuesta: respuestaIA, cita_agendada: citaAgendada });
    } catch (error) {
        console.error('❌ Error en /api/c/:slug/mensaje:', error);
        res.status(500).json({ ok: false, error: 'Error procesando tu mensaje.' });
    }
});

module.exports = router;