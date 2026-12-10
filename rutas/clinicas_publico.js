const express = require('express');
const router = express.Router();
const {
    Clinica,
    PacienteClinica
} = require('../modelos/BaseDatos');
const {
    MODELOS_GEMINI_ACTUALIZADOS,
    obtenerAhoraEcuador,
    formatearFechaBonita,
    asegurarDoctorPrincipal,
    obtenerDisponibilidadClinica,
    agendarCitaPendiente
} = require('../utilidades/agenda');

function normalizarTelefonoEC(tel) {
    let limpio = String(tel || '').replace(/\D/g, '');
    if (limpio.startsWith('09') && limpio.length === 10) {
        limpio = '593' + limpio.substring(1);
    }
    return limpio;
}

function construirTextoDisponibilidadIA(disponibilidad) {
    if (!disponibilidad || !Array.isArray(disponibilidad.dias) || disponibilidad.dias.length === 0) {
        return 'No hay cupos libres en los próximos 7 días. Invita al paciente a escribir por WhatsApp para buscar un espacio especial.';
    }

    const lineas = [];
    for (const dia of disponibilidad.dias.slice(0, 6)) {
        for (const doc of dia.doctores) {
            const horas = doc.cupos.slice(0, 8).map(c => c.hora_inicio).join(', ');
            lineas.push(`- Fecha ${dia.fecha} (${dia.etiqueta}) | Doctor: ${doc.nombre} (${doc.sillon}) | doctor_id: ${doc.doctor_id} | Horas libres: ${horas}`);
        }
    }
    return lineas.join('\n');
}

async function llamarGeminiActualizado(prompt) {
    if (!process.env.GEMINI_API_KEY) return null;

    for (const modelo of MODELOS_GEMINI_ACTUALIZADOS) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${process.env.GEMINI_API_KEY}`;
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: prompt }] }]
                })
            });
            const data = await response.json();
            if (!data.error && data.candidates?.[0]?.content?.parts?.[0]?.text) {
                return data.candidates[0].content.parts[0].text.trim();
            }
        } catch (e) {
            continue;
        }
    }
    return null;
}

// ==========================================
// 1. PÁGINA PÚBLICA DE CADA CLÍNICA / CONSULTORIO (/c/:slug)
// ==========================================
router.get('/c/:slug', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug, activo: true });

        if (!clinica) {
            return res.status(404).send(`
                <!DOCTYPE html>
                <html lang="es">
                <head>
                    <meta charset="UTF-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <title>Consultorio no disponible | Forestadent Ecuador</title>
                    <script src="https://cdn.tailwindcss.com"></script>
                </head>
                <body class="bg-slate-950 min-h-screen flex items-center justify-center p-4 text-center">
                    <div class="bg-white rounded-3xl p-8 max-w-md w-full shadow-2xl border-t-8 border-[#C5A059]">
                        <p class="text-4xl mb-3">🏥</p>
                        <h1 class="text-xl font-extrabold text-slate-900">Enlace no disponible</h1>
                        <p class="text-xs text-slate-500 mt-2 leading-relaxed">Esta clínica o consultorio no se encuentra activo en este momento. Verifica el enlace con tu especialista.</p>
                        <a href="/" class="inline-block mt-6 bg-[#0B1120] text-[#C5A059] text-xs font-extrabold uppercase px-5 py-3 rounded-xl">Ir a Forestadent Ecuador</a>
                    </div>
                </body>
                </html>
            `);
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

        const listaServicios = String(clinica.servicios || '')
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);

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
// 2. API PÚBLICA: CONSULTAR DISPONIBILIDAD REAL MULTI-SILLÓN
// ==========================================
router.get('/api/c/:slug/disponibilidad', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug, activo: true });
        if (!clinica) {
            return res.status(404).json({ ok: false, error: 'Clínica no disponible.' });
        }

        const dias = Math.max(1, Math.min(14, Number(req.query.dias || 7)));
        const doctorIdFiltro = (req.query.doctor_id || '').trim() || null;

        const disponibilidad = await obtenerDisponibilidadClinica(clinica, dias, doctorIdFiltro);
        res.json({ ok: true, disponibilidad });
    } catch (error) {
        console.error('❌ Error en /api/c/:slug/disponibilidad:', error);
        res.status(500).json({ ok: false, error: 'No se pudo consultar la agenda.' });
    }
});

// ==========================================
// 3. API PÚBLICA: REGISTRO DE PACIENTE (SIN DUPLICADOS POR TELÉFONO)
// ==========================================
router.post('/api/c/:slug/registro', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug, activo: true });
        if (!clinica) {
            return res.status(404).json({ ok: false, error: 'Consultorio no encontrado.' });
        }

        const nombre = String(req.body.nombre || '').trim();
        const telefono = normalizarTelefonoEC(req.body.telefono);
        const motivo = String(req.body.motivo || '').trim();

        if (nombre.length < 2) {
            return res.status(400).json({ ok: false, error: 'Por favor ingresa tu nombre completo.' });
        }
        if (telefono.length < 7) {
            return res.status(400).json({ ok: false, error: 'Por favor ingresa un número de WhatsApp válido.' });
        }

        let pac = await PacienteClinica.findOne({
            clinica_id: clinica._id,
            telefono
        });

        if (pac) {
            pac.nombre = nombre;
            if (motivo) pac.motivo = motivo;
            pac.ultima_interaccion = new Date();
            await pac.save();
        } else {
            pac = await new PacienteClinica({
                clinica_id: clinica._id,
                clinica_slug: clinica.slug,
                nombre,
                telefono,
                canal: 'web_ia',
                motivo: motivo || 'Consulta web',
                estado: 'nuevo',
                mensajes: [],
                ultima_interaccion: new Date()
            }).save();
        }

        res.json({
            ok: true,
            paciente: {
                id: String(pac._id),
                nombre: pac.nombre,
                telefono: pac.telefono
            }
        });
    } catch (error) {
        console.error('❌ Error registrando paciente:', error);
        res.status(500).json({ ok: false, error: 'No se pudo registrar tu acceso.' });
    }
});

// ==========================================
// 4. API PÚBLICA: RESERVA DIRECTA 1-CLIC (BLOQUEA EN PENDIENTE_CONFIRMACION)
// ==========================================
router.post('/api/c/:slug/agendar', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug, activo: true });
        if (!clinica) {
            return res.status(404).json({ ok: false, error: 'Consultorio no disponible.' });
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

        let pac = null;
        if (pacienteReq.id) {
            pac = await PacienteClinica.findOne({ _id: pacienteReq.id, clinica_id: clinica._id });
        }
        if (!pac) {
            pac = await PacienteClinica.findOne({ clinica_id: clinica._id, telefono });
        }
        if (!pac) {
            pac = await new PacienteClinica({
                clinica_id: clinica._id,
                clinica_slug: clinica.slug,
                nombre,
                telefono,
                canal: 'web_ia',
                motivo,
                estado: 'agendado'
            }).save();
        }

        const resultado = await agendarCitaPendiente({
            clinica,
            doctorId,
            pacienteId: pac._id,
            pacienteNombre: pac.nombre,
            pacienteTelefono: pac.telefono,
            fecha,
            horaInicio,
            motivo,
            origen: 'web_ia'
        });

        if (!resultado.ok) {
            return res.status(409).json({ ok: false, error: resultado.error });
        }

        const fechaBonita = formatearFechaBonita(resultado.cita.fecha);
        const mensajeConfirmacion = `📅 ¡Listo, **${pac.nombre}**! Tu espacio quedó reservado y bloqueado en agenda (**pendiente de confirmación** por recepción):\n\n• **Especialista:** ${resultado.doctor.nombre} (${resultado.doctor.sillon})\n• **Fecha:** ${fechaBonita} (${resultado.cita.fecha})\n• **Hora:** ${resultado.cita.hora_inicio} – ${resultado.cita.hora_fin} (Hora Ecuador)\n• **Motivo:** ${resultado.cita.motivo}\n\nNuestro equipo confirmará tu cita por WhatsApp muy pronto.`;

        pac.motivo = resultado.cita.motivo;
        pac.resumen_ia = `Cita solicitada: ${fechaBonita} ${resultado.cita.hora_inicio} con ${resultado.doctor.nombre}`;
        pac.mensajes.push(
            { rol: 'usuario', texto: `Solicito reservar cita el ${fechaBonita} a las ${resultado.cita.hora_inicio} con ${resultado.doctor.nombre} (${motivo}).`, fecha: new Date() },
            { rol: 'asistente', texto: mensajeConfirmacion, fecha: new Date() }
        );
        if (pac.mensajes.length > 60) pac.mensajes = pac.mensajes.slice(-60);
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
// 5. API PÚBLICA: CHAT IA CON AGENDAMIENTO AUTOMÁTICO E HISTORIAL
// ==========================================
router.post('/api/c/:slug/mensaje', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim().toLowerCase();
        const clinica = await Clinica.findOne({ slug, activo: true });
        if (!clinica) {
            return res.status(404).json({ ok: false, error: 'Consultorio no disponible.' });
        }

        const mensajeUsuario = String(req.body.mensaje || '').trim();
        const historialReq = Array.isArray(req.body.historial) ? req.body.historial.slice(-8) : [];
        const pacienteReq = req.body.paciente || {};

        if (!mensajeUsuario) {
            return res.status(400).json({ ok: false, error: 'Escribe tu consulta.' });
        }

        // Ubicar paciente en MongoDB
        let pac = null;
        if (pacienteReq.id) {
            pac = await PacienteClinica.findOne({ _id: pacienteReq.id, clinica_id: clinica._id });
        }
        if (!pac && pacienteReq.telefono) {
            pac = await PacienteClinica.findOne({
                clinica_id: clinica._id,
                telefono: normalizarTelefonoEC(pacienteReq.telefono)
            });
        }

        // Disponibilidad real actualizada para que la IA solo ofrezca cupos libres
        const disponibilidad = await obtenerDisponibilidadClinica(clinica, 7);
        const ahoraEC = obtenerAhoraEcuador();
        const textoCupos = construirTextoDisponibilidadIA(disponibilidad);

        const historialTxt = historialReq
            .map(h => `${h.rol === 'usuario' ? 'Paciente' : 'Asistente'}: ${h.texto}`)
            .join('\n');

        const prompt = `
Eres el Asistente Virtual oficial de "${clinica.nombre}" (${clinica.tipo}, en ${clinica.ciudad || 'Ecuador'}).
Responsable: ${clinica.responsable || clinica.nombre}.
Dirección: ${clinica.direccion || 'Consultar en recepción'}.
Horarios de referencia: ${clinica.horarios || 'Lunes a Viernes'}.
Servicios que ofrece: ${clinica.servicios || 'Ortodoncia y valoración'}.
Instrucciones adicionales del doctor: ${clinica.instrucciones_ia || 'Atiende con amabilidad, responde claro y ofrece agendar valoración.'}

FECHA Y HORA ACTUAL EN ECUADOR (UTC-5): ${ahoraEC.fechaStr} (${formatearFechaBonita(ahoraEC.fechaStr)}) ${ahoraEC.horaStr}

DISPONIBILIDAD REAL EN AGENDA MULTI-SILLÓN (PRÓXIMOS DÍAS):
${textoCupos}

REGLAS OBLIGATORIAS:
1. Responde en español, de forma cálida, breve (máximo 4-5 líneas), profesional y sin inventar precios ni diagnósticos médicos definitivos.
2. Si el paciente pregunta por citas u horarios, ofrece ÚNICAMENTE días y horas que aparezcan en "DISPONIBILIDAD REAL EN AGENDA" (menciona el nombre del especialista si hay más de uno). También recuérdale que puede usar el botón "📅 Ver horarios y reservar" en pantalla.
3. Si el paciente CONFIRMA explícitamente un día y una hora exacta que SÍ figura libre en la lista anterior, debes agendarlo colocando EXACTAMENTE al final de tu respuesta esta etiqueta (sin backticks ni explicaciones sobre la etiqueta):
   [[AGENDAR|DOCTOR_ID|YYYY-MM-DD|HH:MM|MOTIVO_CORTO]]
   Ejemplo: [[AGENDAR|65f123abc...|2026-12-10|10:30|Valoración ortodoncia]]
4. NUNCA uses [[AGENDAR|...]] si el paciente aún no eligió día y hora exacta, o si la hora no aparece en la lista de horas libres.
5. Toda cita reservada queda bloqueada en estado "pendiente de confirmación" por el equipo de la clínica.

PACIENTE ACTUAL: ${pac ? pac.nombre : (pacienteReq.nombre || 'Paciente')}
HISTORIAL RECIENTE:
${historialTxt}

MENSAJE NUEVO DEL PACIENTE:
${mensajeUsuario}
`.trim();

        let respuestaIA = await llamarGeminiActualizado(prompt);
        if (!respuestaIA) {
            respuestaIA = `Gracias por escribir a **${clinica.nombre}**. En este momento puedes revisar nuestros horarios libres tocando el botón **📅 Ver horarios y reservar**, o escribirnos directo por WhatsApp para ayudarte de inmediato.`;
        }

        // Detectar si Gemini emitió orden de agendamiento real [[AGENDAR|doctorId|fecha|hora|motivo]]
        let citaAgendada = null;
        const regexAgendar = /\[\[AGENDAR\|([^|\]]+)\|(\d{4}-\d{2}-\d{2})\|(\d{1,2}:\d{2})\|([^\]]*)\]\]/i;
        const matchAg = respuestaIA.match(regexAgendar);

        if (matchAg) {
            // Quitar la etiqueta interna de la vista del paciente
            respuestaIA = respuestaIA.replace(regexAgendar, '').trim();

            const [, docIdCmd, fechaCmd, horaCmd, motivoCmd] = matchAg;
            if (pac) {
                const resAg = await agendarCitaPendiente({
                    clinica,
                    doctorId: docIdCmd.trim(),
                    pacienteId: pac._id,
                    pacienteNombre: pac.nombre,
                    pacienteTelefono: pac.telefono,
                    fecha: fechaCmd.trim(),
                    horaInicio: horaCmd.trim(),
                    motivo: (motivoCmd || 'Valoración inicial').trim(),
                    origen: 'web_ia'
                });

                if (resAg.ok) {
                    const fechaBonita = formatearFechaBonita(resAg.cita.fecha);
                    citaAgendada = {
                        id: String(resAg.cita._id),
                        fecha: resAg.cita.fecha,
                        fecha_bonita: fechaBonita,
                        hora_inicio: resAg.cita.hora_inicio,
                        hora_fin: resAg.cita.hora_fin,
                        estado: resAg.cita.estado,
                        doctor_nombre: resAg.doctor.nombre,
                        sillon: resAg.doctor.sillon,
                        motivo: resAg.cita.motivo
                    };
                    if (!respuestaIA) {
                        respuestaIA = `¡Listo! Reservé tu cita con **${resAg.doctor.nombre}** el **${fechaBonita}** a las **${resAg.cita.hora_inicio}** (pendiente de confirmación).`;
                    }
                } else {
                    respuestaIA += `\n\n⚠️ *Nota de agenda:* ${resAg.error}`;
                }
            }
        }

        // Guardar conversación completa en el Mini-CRM del paciente
        if (pac) {
            pac.motivo = mensajeUsuario.substring(0, 180);
            pac.resumen_ia = citaAgendada
                ? `Cita reservada: ${citaAgendada.fecha_bonita} ${citaAgendada.hora_inicio} (${citaAgendada.doctor_nombre})`
                : respuestaIA.substring(0, 220);
            pac.mensajes.push(
                { rol: 'usuario', texto: mensajeUsuario, fecha: new Date() },
                { rol: 'asistente', texto: respuestaIA, fecha: new Date() }
            );
            if (pac.mensajes.length > 60) {
                pac.mensajes = pac.mensajes.slice(-60);
            }
            pac.ultima_interaccion = new Date();
            await pac.save();
        }

        res.json({
            ok: true,
            respuesta: respuestaIA,
            cita_agendada: citaAgendada
        });
    } catch (error) {
        console.error('❌ Error en /api/c/:slug/mensaje:', error);
        res.status(500).json({ ok: false, error: 'Error procesando tu mensaje.' });
    }
});

module.exports = router;