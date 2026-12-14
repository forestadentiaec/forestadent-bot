const express = require('express');
const router = express.Router();
const {
    Clinica,
    DoctorClinica,
    PacienteClinica,
    HistoriaClinica,
    obtenerSiguienteNumeroPaciente
} = require('../modelos/BaseDatos');
const {
    cloudinaryEstaConfigurado,
    manejarSubidaImagen,
    subirImagenCloudinary,
    eliminarImagenCloudinary
} = require('../utilidades/cloudinary');
const { asegurarDoctorPrincipal } = require('../utilidades/agenda');
const {
    MODELOS_CHAT_ECONOMICOS,
    obtenerEstadoCuentaNormalizado,
    calcularSaldoCreditosMemoria,
    consumirCreditoIA
} = require('../utilidades/creditos');
const { transmitirPdfClinico } = require('../utilidades/pdf_clinico');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ==========================================
// 1. MIDDLEWARES LIVIANOS DE SESIÓN Y ESTADO
// ==========================================
async function verificarSesionErp(req, res, next) {
    try {
        if (!req.session || !req.session.clinicaId) {
            return res.redirect('/mi-clinica/login');
        }
        const clinica = await Clinica.findById(req.session.clinicaId);
        const estado = obtenerEstadoCuentaNormalizado(clinica);
        const esSoporte = Boolean(req.session.modoSoporteClinica);

        if (!clinica || (estado === 'bloqueado' && !esSoporte)) {
            return res.redirect('/mi-clinica/login?msg=Cuenta+no+disponible');
        }

        req.clinica = clinica;
        req.rolClinica = req.session.clinicaRol || 'admin';
        req.estadoCuenta = estado;
        req.esSoloLectura = estado === 'solo_lectura';
        req.esModoSoporte = esSoporte;
        req.doctorActual = null;

        if (req.rolClinica === 'doctor') {
            const doc = await DoctorClinica.findOne({ _id: req.session.doctorId, clinica_id: clinica._id });
            if (!doc || !doc.activo) return res.redirect('/mi-clinica/login');
            req.doctorActual = doc;
        }
        next();
    } catch (e) {
        console.error('❌ Error sesión ERP:', e);
        res.redirect('/mi-clinica/login');
    }
}

function requerirActivoErp(req, res, next) {
    if (req.esSoloLectura && !req.esModoSoporte) {
        const esJson = req.xhr || (req.headers.accept || '').includes('application/json');
        const msg = '🟡 Cuenta en Modo Solo Lectura: puedes consultar y descargar PDFs, pero las ediciones están pausadas.';
        if (esJson) return res.status(403).json({ ok: false, error: msg });
        req.session.alertaErp = { tipo: 'error', texto: msg };
        return res.redirect(req.get('referer') || '/mi-clinica/panel');
    }
    next();
}

async function contarFotosClinica(clinicaId) {
    const agg = await HistoriaClinica.aggregate([
        { $match: { clinica_id: clinicaId } },
        { $project: { n: { $size: { $ifNull: ['$fotos', []] } } } },
        { $group: { _id: null, total: { $sum: '$n' } } }
    ]);
    return agg[0]?.total || 0;
}

// ==========================================
// 2. VISTA PRINCIPAL: EXPEDIENTE CLÍNICO DEL PACIENTE
// ==========================================
router.get('/mi-clinica/paciente/:id/expediente', verificarSesionErp, async (req, res) => {
    try {
        const clinica = req.clinica;
        const filtroPac = { _id: req.params.id, clinica_id: clinica._id };
        if (req.rolClinica === 'doctor') {
            filtroPac.$or = [{ doctor_id: req.doctorActual._id }, { doctor_id: null }];
        }

        const [paciente, doctores, fotosClinica] = await Promise.all([
            PacienteClinica.findOne(filtroPac),
            asegurarDoctorPrincipal(clinica),
            contarFotosClinica(clinica._id)
        ]);

        if (!paciente) {
            req.session.alertaPanelClinica = { tipo: 'error', texto: 'Paciente no encontrado.' };
            return res.redirect('/mi-clinica/panel?tab=pacientes');
        }

        // Asegurar número de paciente correlativo si era un registro previo al Bloque 1
        if (!paciente.numero_paciente) {
            paciente.numero_paciente = await obtenerSiguienteNumeroPaciente(clinica._id);
            await paciente.save();
        }

        let historia = await HistoriaClinica.findOne({ clinica_id: clinica._id, paciente_id: paciente._id }).lean();
        if (!historia) {
            historia = (await new HistoriaClinica({
                clinica_id: clinica._id,
                paciente_id: paciente._id
            }).save()).toObject();
        }

        const saldoIA = calcularSaldoCreditosMemoria(clinica);
        const doctorDefecto = req.doctorActual
            || doctores.find(d => String(d._id) === String(paciente.doctor_id))
            || doctores.find(d => d.es_principal)
            || doctores[0];

        const alertaErp = req.session.alertaErp || null;
        delete req.session.alertaErp;

        const fotoInicio = (historia.fotos || []).find(f => f.tipo === 'inicio') || null;
        const fotoFinal = (historia.fotos || []).find(f => f.tipo === 'final') || null;

        res.render('expediente_paciente', {
            clinica,
            paciente: paciente.toObject(),
            historia,
            doctores,
            doctorDefecto,
            saldoIA,
            fotosClinica,
            fotoInicio,
            fotoFinal,
            cloudActivo: cloudinaryEstaConfigurado(),
            esSoloLectura: req.esSoloLectura && !req.esModoSoporte,
            esAdmin: req.rolClinica === 'admin',
            alertaErp
        });
    } catch (error) {
        console.error('❌ Error abriendo expediente:', error);
        res.redirect('/mi-clinica/panel?tab=pacientes');
    }
});

// ==========================================
// 3. GUARDAR FICHA DEL PACIENTE + HISTORIA CLÍNICA + ODONTOGRAMA
// ==========================================
router.post('/mi-clinica/paciente/:id/expediente/guardar', verificarSesionErp, requerirActivoErp, async (req, res) => {
    try {
        const clinica = req.clinica;
        const paciente = await PacienteClinica.findOne({ _id: req.params.id, clinica_id: clinica._id });
        if (!paciente) return res.redirect('/mi-clinica/panel?tab=pacientes');

        // 1) Actualizar datos de identificación (incluye N° editable y cédula/representante)
        const numNuevo = Number(req.body.numero_paciente || 0);
        if (numNuevo > 0) paciente.numero_paciente = Math.floor(numNuevo);
        if (typeof req.body.cedula === 'string') paciente.cedula = req.body.cedula.trim();
        if (typeof req.body.nombre_representante === 'string') paciente.nombre_representante = req.body.nombre_representante.trim();
        if (typeof req.body.fecha_nacimiento === 'string') paciente.fecha_nacimiento = req.body.fecha_nacimiento.trim();

        const estadoTrat = ['valoracion', 'activo', 'retencion', 'finalizado'].includes(req.body.estado_tratamiento)
            ? req.body.estado_tratamiento : 'activo';

        if (estadoTrat === 'finalizado') paciente.estado = 'finalizado';
        else if (estadoTrat === 'activo' || estadoTrat === 'retencion') paciente.estado = 'en_tratamiento';
        await paciente.save();

        // 2) Parsear odontograma JSON seguro
        let odontograma = {};
        if (req.body.odontograma_json) {
            try {
                const parsed = JSON.parse(req.body.odontograma_json);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) odontograma = parsed;
            } catch (e) {}
        }

        // 3) Programar o cancelar ventana de cortesía de 30 días para borrado de fotos
        const historiaPrevia = await HistoriaClinica.findOne({ clinica_id: clinica._id, paciente_id: paciente._id }).select('estado_tratamiento fecha_borrado_fotos_programado').lean();
        let fechaAlta = null;
        let fechaBorrado = null;
        if (estadoTrat === 'finalizado') {
            fechaAlta = new Date();
            fechaBorrado = historiaPrevia?.fecha_borrado_fotos_programado
                ? historiaPrevia.fecha_borrado_fotos_programado
                : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        }

        await HistoriaClinica.findOneAndUpdate(
            { clinica_id: clinica._id, paciente_id: paciente._id },
            {
                $set: {
                    alergias: String(req.body.alergias || 'Ninguna conocida').trim(),
                    antecedentes_medicos: String(req.body.antecedentes_medicos || '').trim(),
                    medicacion_actual: String(req.body.medicacion_actual || '').trim(),
                    maloclusion: String(req.body.maloclusion || 'Clase I').trim(),
                    sistema_brackets: String(req.body.sistema_brackets || '').trim(),
                    prescripcion_slot: String(req.body.prescripcion_slot || '.022').trim(),
                    fecha_inicio_tratamiento: String(req.body.fecha_inicio_tratamiento || '').trim(),
                    duracion_estimada_meses: Math.max(1, Math.min(60, Number(req.body.duracion_estimada_meses || 18))),
                    estado_tratamiento: estadoTrat,
                    fecha_alta_tratamiento: fechaAlta,
                    fecha_borrado_fotos_programado: fechaBorrado,
                    enlace_drive_externo: String(req.body.enlace_drive_externo || '').trim(),
                    diagnostico_plan: String(req.body.diagnostico_plan || '').trim(),
                    odontograma_notas: odontograma,
                    fecha_actualizacion: new Date()
                }
            },
            { upsert: true }
        );

        req.session.alertaErp = {
            tipo: 'ok',
            texto: estadoTrat === 'finalizado'
                ? '✅ Expediente guardado. Tratamiento marcado como FINALIZADO: las 2 fotos se conservarán 30 días para descarga y luego se limpiarán automáticamente.'
                : '✅ Historia clínica y odontograma actualizados.'
        };
        res.redirect(`/mi-clinica/paciente/${paciente._id}/expediente`);
    } catch (error) {
        console.error('❌ Error guardando expediente:', error);
        req.session.alertaErp = { tipo: 'error', texto: 'No se pudo guardar la historia clínica.' };
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente`);
    }
});

// ==========================================
// 4. EVOLUCIÓN CLÍNICA + COPILOTO IA (GEMINI 2.5 FLASH-LITE)
// ==========================================
router.post('/mi-clinica/paciente/:id/evolucion', verificarSesionErp, requerirActivoErp, async (req, res) => {
    try {
        const procedimiento = String(req.body.procedimiento || '').trim();
        if (!procedimiento) {
            req.session.alertaErp = { tipo: 'error', texto: 'Escribe el procedimiento realizado en el control.' };
            return res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente`);
        }

        const doctorNombre = req.doctorActual
            ? req.doctorActual.nombre
            : (String(req.body.doctor_nombre || req.clinica.responsable || req.clinica.nombre).trim());

        await HistoriaClinica.findOneAndUpdate(
            { clinica_id: req.clinica._id, paciente_id: req.params.id },
            {
                $push: {
                    evoluciones: {
                        $each: [{
                            fecha: new Date(),
                            doctor_nombre: doctorNombre,
                            arco_superior: String(req.body.arco_superior || '').trim(),
                            arco_inferior: String(req.body.arco_inferior || '').trim(),
                            procedimiento,
                            indicaciones_paciente: String(req.body.indicaciones_paciente || '').trim(),
                            proxima_cita_sugerida: String(req.body.proxima_cita_sugerida || '').trim()
                        }],
                        $position: 0
                    }
                },
                $set: { fecha_actualizacion: new Date() }
            },
            { upsert: true }
        );

        await PacienteClinica.updateOne(
            { _id: req.params.id, clinica_id: req.clinica._id },
            { $set: { ultima_interaccion: new Date() } }
        );

        req.session.alertaErp = { tipo: 'ok', texto: '✅ Evolución clínica agregada al expediente.' };
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente`);
    } catch (error) {
        console.error('❌ Error guardando evolución:', error);
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente`);
    }
});

router.post('/mi-clinica/paciente/:id/evolucion-ia', verificarSesionErp, requerirActivoErp, async (req, res) => {
    try {
        const apuntes = String(req.body.apuntes || '').trim();
        const arcoSup = String(req.body.arco_superior || '').trim();
        const arcoInf = String(req.body.arco_inferior || '').trim();
        if (apuntes.length < 3) {
            return res.status(400).json({ ok: false, error: 'Escribe unas palabras clave del control (ej: cambio arco 016 NiTi, cadena 13-23).' });
        }

        const consumo = await consumirCreditoIA(req.clinica);
        if (!consumo.permitido) {
            return res.status(403).json({ ok: false, error: consumo.motivo });
        }

        const prompt = `Eres un asistente clínico experto en ortodoncia. Convierte estos apuntes rápidos del doctor en una evolución clínica formal breve y en indicaciones claras para el paciente.
Apuntes: "${apuntes}"
Arco superior: "${arcoSup || 'N/A'}" | Arco inferior: "${arcoInf || 'N/A'}"
Responde ÚNICAMENTE con un JSON válido sin texto extra ni markdown, con estas dos llaves exactas:
{"procedimiento": "texto clínico profesional de 2-3 líneas en español", "indicaciones_paciente": "recomendaciones claras de cuidado en casa de 1-2 líneas"}`;

        let textoCrudo = null;
        for (const modelo of MODELOS_CHAT_ECONOMICOS) {
            try {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${consumo.apiKey}`;
                const resp = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
                });
                const data = await resp.json();
                const cand = data?.candidates?.[0]?.content?.parts?.[0]?.text;
                if (!data.error && cand) { textoCrudo = cand.trim(); break; }
            } catch (e) { continue; }
        }

        if (!textoCrudo) return res.status(502).json({ ok: false, error: 'No se pudo contactar a la IA en este momento.' });

        const limpio = textoCrudo.replace(/```json|```/gi, '').trim();
        let resultado = { procedimiento: limpio, indicaciones_paciente: '' };
        try {
            const parsed = JSON.parse(limpio);
            if (parsed.procedimiento) resultado = parsed;
        } catch (e) {}

        res.json({ ok: true, ...resultado, creditos_disponibles: consumo.saldo?.disponibles });
    } catch (error) {
        console.error('❌ Error copiloto evolución IA:', error);
        res.status(500).json({ ok: false, error: 'Error procesando nota con IA.' });
    }
});

// ==========================================
// 5. SUBIR Y ELIMINAR 2 FOTOS CLÍNICAS (COMPRIMIDAS EN NAVEGADOR)
// ==========================================
router.post('/mi-clinica/paciente/:id/foto', verificarSesionErp, requerirActivoErp, manejarSubidaImagen('foto_archivo'), async (req, res) => {
    try {
        const tipo = req.body.tipo === 'final' ? 'final' : 'inicio';
        if (req.errorSubida || !req.file?.buffer) {
            return res.status(400).json({ ok: false, error: req.errorSubida || 'No se recibió ninguna imagen.' });
        }

        if (!cloudinaryEstaConfigurado()) {
            return res.status(400).json({
                ok: false,
                error: 'Falta configurar CLOUDINARY_URL en las variables de entorno de Render para almacenar fotos clínicas.'
            });
        }

        let historia = await HistoriaClinica.findOne({ clinica_id: req.clinica._id, paciente_id: req.params.id });
        if (!historia) {
            historia = new HistoriaClinica({ clinica_id: req.clinica._id, paciente_id: req.params.id });
        }

        const idxExistente = historia.fotos.findIndex(f => f.tipo === tipo);
        if (idxExistente === -1) {
            const saldo = calcularSaldoCreditosMemoria(req.clinica);
            const usadas = await contarFotosClinica(req.clinica._id);
            if (usadas >= saldo.limite_fotos) {
                return res.status(403).json({
                    ok: false,
                    error: `Alcanzaste tu cupo de ${saldo.limite_fotos} fotos activas (${saldo.nombre_nivel}). Marca tratamientos finalizados o sube a Cliente Top (150 fotos).`
                });
            }
        }

        const subida = await subirImagenCloudinary(req.file.buffer, 'forestadent_fotos_clinicas', 1280);

        if (idxExistente !== -1) {
            const anteriorId = historia.fotos[idxExistente].public_id;
            if (anteriorId) await eliminarImagenCloudinary(anteriorId).catch(() => {});
            historia.fotos[idxExistente] = {
                tipo,
                url: subida.url,
                public_id: subida.public_id,
                etiqueta: String(req.body.etiqueta || (tipo === 'inicio' ? 'Foto de llegada' : 'Foto final')).trim(),
                visible_paciente: req.body.visible_paciente !== '0',
                fecha: new Date()
            };
        } else {
            historia.fotos.push({
                tipo,
                url: subida.url,
                public_id: subida.public_id,
                etiqueta: String(req.body.etiqueta || (tipo === 'inicio' ? 'Foto de llegada' : 'Foto final')).trim(),
                visible_paciente: req.body.visible_paciente !== '0',
                fecha: new Date()
            });
        }

        historia.fecha_actualizacion = new Date();
        await historia.save();
        res.json({ ok: true, url: subida.url });
    } catch (error) {
        console.error('❌ Error subiendo foto clínica:', error);
        res.status(500).json({ ok: false, error: 'Error subiendo la fotografía.' });
    }
});

router.post('/mi-clinica/paciente/:id/foto/:tipo/eliminar', verificarSesionErp, requerirActivoErp, async (req, res) => {
    try {
        const tipo = req.params.tipo === 'final' ? 'final' : 'inicio';
        const historia = await HistoriaClinica.findOne({ clinica_id: req.clinica._id, paciente_id: req.params.id });
        if (historia) {
            const foto = historia.fotos.find(f => f.tipo === tipo);
            if (foto?.public_id && cloudinaryEstaConfigurado()) {
                await eliminarImagenCloudinary(foto.public_id).catch(() => {});
            }
            historia.fotos = historia.fotos.filter(f => f.tipo !== tipo);
            await historia.save();
        }
        req.session.alertaErp = { tipo: 'ok', texto: '✅ Fotografía eliminada y espacio liberado.' };
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente`);
    } catch (e) {
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente`);
    }
});

// ==========================================
// 6. GENERAR PDFs FIRMADOS EN 1 CLIC (DISPONIBLE INCLUSO EN SOLO LECTURA)
// ==========================================
router.post('/mi-clinica/paciente/:id/pdf/:tipo', verificarSesionErp, async (req, res) => {
    try {
        const tiposValidos = ['receta', 'certificado', 'orden_estudios'];
        const tipo = tiposValidos.includes(req.params.tipo) ? req.params.tipo : 'receta';

        const [paciente, doctores] = await Promise.all([
            PacienteClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id }).lean(),
            asegurarDoctorPrincipal(req.clinica)
        ]);
        if (!paciente) return res.status(404).send('Paciente no encontrado.');

        const docSeleccionado = req.doctorActual
            || doctores.find(d => String(d._id) === String(req.body.doctor_id))
            || doctores.find(d => d.es_principal)
            || doctores[0];

        let estudios = req.body.estudios || [];
        if (!Array.isArray(estudios)) estudios = [estudios];

        await transmitirPdfClinico(res, {
            tipo,
            clinica: req.clinica,
            doctor: docSeleccionado,
            paciente,
            datos: {
                contenido: String(req.body.contenido || '').trim(),
                indicaciones: String(req.body.indicaciones || '').trim(),
                motivo: String(req.body.motivo || '').trim(),
                horario_atencion: String(req.body.horario_atencion || '').trim(),
                reposo: String(req.body.reposo || '').trim(),
                estudios: estudios.map(s => String(s || '').trim()).filter(Boolean)
            }
        });
    } catch (error) {
        console.error('❌ Error generando PDF clínico:', error);
        res.status(500).send('No se pudo generar el documento PDF.');
    }
});

// ==========================================
// 7. FIRMA Y SELLO PRECARGADOS DEL DOCTOR (/mi-clinica/mi-firma)
// ==========================================
router.get('/mi-clinica/mi-firma', verificarSesionErp, async (req, res) => {
    try {
        const c = req.clinica;
        const esAdmin = req.rolClinica === 'admin';
        const doctores = await asegurarDoctorPrincipal(c);
        const docObjetivo = esAdmin
            ? (doctores.find(d => String(d._id) === String(req.query.doc_id)) || doctores.find(d => d.es_principal) || doctores[0])
            : req.doctorActual;

        const alerta = req.session.alertaFirma || null;
        delete req.session.alertaFirma;

        const selectorDocs = esAdmin && doctores.length > 1 ? `
            <form method="GET" action="/mi-clinica/mi-firma" class="mb-5 flex items-center gap-2">
                <label class="text-xs font-bold text-slate-600">Firma de:</label>
                <select name="doc_id" onchange="this.form.submit()" class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold bg-white">
                    ${doctores.map(d => `<option value="${d._id}" ${String(d._id) === String(docObjetivo._id) ? 'selected' : ''}>${esc(d.nombre)} (${esc(d.sillon)})</option>`).join('')}
                </select>
            </form>` : '';

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Firma y Sello Profesional | ${esc(c.nombre)}</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
            <style>body { font-family: 'Inter', sans-serif; }</style>
        </head>
        <body class="bg-slate-100 min-h-screen p-4 md:p-8 text-slate-900">
            <div class="max-w-3xl mx-auto">
                <div class="flex items-center justify-between mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Documentos Firmados en 1 Clic</span>
                        <h1 class="text-2xl font-extrabold text-slate-900">✍️ Firma y Sello del Doctor</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Aparecerá automáticamente en recetas, certificados, órdenes de estudios y cotizaciones PDF.</p>
                    </div>
                    <a href="/mi-clinica/panel?tab=pacientes" class="bg-[#0B1120] hover:bg-slate-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl">← Volver al Panel</a>
                </div>

                ${alerta ? `<div class="mb-5 px-4 py-3 rounded-xl text-xs font-bold border ${alerta.tipo === 'error' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}">${esc(alerta.texto)}</div>` : ''}
                ${selectorDocs}

                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-6">
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Especialidad en Documentos</label>
                            <input type="text" id="inputEsp" value="${esc(docObjetivo.especialidad || 'Ortodoncia')}" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Registro Profesional (MSP / SENESCYT)</label>
                            <input type="text" id="inputReg" value="${esc(docObjetivo.registro_profesional || '')}" placeholder="Ej: Reg. MSP 123456" class="w-full border border-slate-300 rounded-xl px-3 py-2 text-xs font-semibold">
                        </div>
                    </div>

                    ${docObjetivo.firma_url ? `
                    <div class="p-4 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-4">
                        <div>
                            <p class="text-[11px] font-extrabold text-slate-500 uppercase mb-1">Firma precargada actual</p>
                            <img src="${esc(docObjetivo.firma_url)}" alt="Firma" class="max-h-20 object-contain bg-white border border-slate-200 rounded-lg p-2">
                        </div>
                        <form action="/mi-clinica/mi-firma/eliminar" method="POST">
                            <input type="hidden" name="doctor_id" value="${docObjetivo._id}">
                            <button type="submit" class="bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold px-3 py-2 rounded-xl">🗑 Quitar firma</button>
                        </form>
                    </div>` : ''}

                    <div>
                        <div class="flex items-center justify-between mb-2">
                            <label class="text-xs font-extrabold text-slate-800 uppercase">Opción A — Traza tu firma aquí (mouse o dedo)</label>
                            <button type="button" onclick="limpiarCanvas()" class="text-xs font-bold text-slate-500 hover:text-slate-900">🧹 Limpiar trazo</button>
                        </div>
                        <canvas id="padFirma" width="520" height="160" class="w-full max-w-[520px] h-40 border-2 border-dashed border-slate-300 rounded-2xl bg-white cursor-crosshair touch-none"></canvas>
                    </div>

                    <div class="pt-2 border-t border-slate-100">
                        <label class="block text-xs font-extrabold text-slate-800 uppercase mb-1.5">Opción B — O sube una foto/PNG de tu firma y sello</label>
                        <input type="file" id="archivoFirma" accept="image/*" class="w-full border border-slate-300 rounded-xl p-2 text-xs bg-slate-50">
                        <p class="text-[11px] text-slate-400 mt-1">Se optimiza automáticamente en tu dispositivo a menos de 40 KB en formato PNG.</p>
                    </div>

                    <div class="flex justify-end gap-3 pt-2">
                        <button type="button" id="btnGuardarFirma" onclick="guardarFirma()" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase px-6 py-3 rounded-xl shadow transition">💾 Guardar Firma y Registro</button>
                    </div>
                </div>
            </div>

            <script>
                const canvas = document.getElementById('padFirma');
                const ctx = canvas.getContext('2d');
                ctx.lineWidth = 2.4;
                ctx.lineCap = 'round';
                ctx.strokeStyle = '#0B1120';
                let dibujando = false;
                let hayTrazo = false;

                function pos(e) {
                    const r = canvas.getBoundingClientRect();
                    const t = e.touches ? e.touches[0] : e;
                    return { x: (t.clientX - r.left) * (canvas.width / r.width), y: (t.clientY - r.top) * (canvas.height / r.height) };
                }
                function ini(e) { e.preventDefault(); dibujando = true; hayTrazo = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); }
                function mov(e) { if (!dibujando) return; e.preventDefault(); const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); }
                function fin() { dibujando = false; }

                canvas.addEventListener('mousedown', ini); canvas.addEventListener('mousemove', mov); window.addEventListener('mouseup', fin);
                canvas.addEventListener('touchstart', ini, { passive: false }); canvas.addEventListener('touchmove', mov, { passive: false }); window.addEventListener('touchend', fin);

                function limpiarCanvas() { ctx.clearRect(0, 0, canvas.width, canvas.height); hayTrazo = false; }

                function redimensionarArchivoPng(file) {
                    return new Promise((resolve, reject) => {
                        const img = new Image();
                        img.onload = () => {
                            const maxW = 500, maxH = 180;
                            const ratio = Math.min(maxW / img.width, maxH / img.height, 1);
                            const c = document.createElement('canvas');
                            c.width = Math.round(img.width * ratio);
                            c.height = Math.round(img.height * ratio);
                            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                            c.toBlob(b => resolve(b), 'image/png');
                        };
                        img.onerror = reject;
                        img.src = URL.createObjectURL(file);
                    });
                }

                async function guardarFirma() {
                    const btn = document.getElementById('btnGuardarFirma');
                    btn.disabled = true; btn.textContent = 'Guardando...';
                    try {
                        const fd = new FormData();
                        fd.append('doctor_id', '${docObjetivo._id}');
                        fd.append('especialidad', document.getElementById('inputEsp').value);
                        fd.append('registro_profesional', document.getElementById('inputReg').value);

                        const fileInput = document.getElementById('archivoFirma');
                        if (fileInput.files && fileInput.files[0]) {
                            const pngBlob = await redimensionarArchivoPng(fileInput.files[0]);
                            fd.append('firma_archivo', pngBlob, 'firma.png');
                        } else if (hayTrazo) {
                            const pngBlob = await new Promise(r => canvas.toBlob(r, 'image/png'));
                            fd.append('firma_archivo', pngBlob, 'firma.png');
                        }

                        const resp = await fetch('/mi-clinica/mi-firma/guardar', { method: 'POST', body: fd });
                        const data = await resp.json();
                        if (!data.ok) {
                            alert('⚠️ ' + (data.error || 'No se pudo guardar.'));
                            btn.disabled = false; btn.textContent = '💾 Guardar Firma y Registro';
                            return;
                        }
                        window.location.href = '/mi-clinica/mi-firma?doc_id=${docObjetivo._id}';
                    } catch (err) {
                        alert('❌ Error procesando firma.');
                        btn.disabled = false; btn.textContent = '💾 Guardar Firma y Registro';
                    }
                }
            </script>
        </body>
        </html>`);
    } catch (error) {
        console.error('❌ Error cargando /mi-clinica/mi-firma:', error);
        res.redirect('/mi-clinica/panel');
    }
});

router.post('/mi-clinica/mi-firma/guardar', verificarSesionErp, requerirActivoErp, manejarSubidaImagen('firma_archivo'), async (req, res) => {
    try {
        const targetId = req.rolClinica === 'doctor' ? req.doctorActual._id : req.body.doctor_id;
        const doc = await DoctorClinica.findOne({ _id: targetId, clinica_id: req.clinica._id });
        if (!doc) return res.status(404).json({ ok: false, error: 'Doctor no encontrado.' });

        if (typeof req.body.especialidad === 'string') doc.especialidad = req.body.especialidad.trim();
        if (typeof req.body.registro_profesional === 'string') doc.registro_profesional = req.body.registro_profesional.trim();

        if (req.file?.buffer) {
            if (cloudinaryEstaConfigurado()) {
                const subido = await subirImagenCloudinary(req.file.buffer, 'forestadent_firmas', 500);
                if (doc.firma_public_id) await eliminarImagenCloudinary(doc.firma_public_id).catch(() => {});
                doc.firma_url = subido.url;
                doc.firma_public_id = subido.public_id;
            } else {
                // Respaldo liviano si Cloudinary aún no está activo (tope 75 KB)
                if (req.file.buffer.length > 75 * 1024) {
                    return res.status(400).json({ ok: false, error: 'La imagen es muy pesada. Traza tu firma en el recuadro o activa CLOUDINARY_URL.' });
                }
                doc.firma_url = `data:image/png;base64,${req.file.buffer.toString('base64')}`;
                doc.firma_public_id = '';
            }
        }

        await doc.save();
        req.session.alertaFirma = { tipo: 'ok', texto: '✅ Firma y registro profesional guardados. Ya aparecerán en tus PDFs.' };
        res.json({ ok: true });
    } catch (error) {
        console.error('❌ Error guardando firma:', error);
        res.status(500).json({ ok: false, error: 'Error guardando firma.' });
    }
});

router.post('/mi-clinica/mi-firma/eliminar', verificarSesionErp, requerirActivoErp, async (req, res) => {
    try {
        const targetId = req.rolClinica === 'doctor' ? req.doctorActual._id : req.body.doctor_id;
        const doc = await DoctorClinica.findOne({ _id: targetId, clinica_id: req.clinica._id });
        if (doc) {
            if (doc.firma_public_id && cloudinaryEstaConfigurado()) {
                await eliminarImagenCloudinary(doc.firma_public_id).catch(() => {});
            }
            doc.firma_url = '';
            doc.firma_public_id = '';
            await doc.save();
        }
        req.session.alertaFirma = { tipo: 'ok', texto: '✅ Firma eliminada.' };
        res.redirect(`/mi-clinica/mi-firma?doc_id=${targetId}`);
    } catch (e) {
        res.redirect('/mi-clinica/mi-firma');
    }
});

// ==========================================
// 8. LIMPIEZA AUTOMÁTICA DE FOTOS TRAS 30 DÍAS DE ALTA
// ==========================================
async function limpiarFotosVencidas() {
    try {
        const ahora = new Date();
        const vencidas = await HistoriaClinica.find({
            estado_tratamiento: 'finalizado',
            fecha_borrado_fotos_programado: { $lte: ahora },
            'fotos.0': { $exists: true }
        }).select('_id fotos.public_id').limit(50).lean();

        if (!vencidas.length) return;
        for (const h of vencidas) {
            if (cloudinaryEstaConfigurado()) {
                for (const f of (h.fotos || [])) {
                    if (f.public_id) await eliminarImagenCloudinary(f.public_id).catch(() => {});
                }
            }
            await HistoriaClinica.updateOne(
                { _id: h._id },
                { $set: { fotos: [], fecha_borrado_fotos_programado: null } }
            );
        }
        console.log(`🧹 Limpieza automática: se liberaron fotos de ${vencidas.length} tratamiento(s) finalizado(s) >30 días.`);
    } catch (e) {
        console.error('⚠️ Error en limpieza automática de fotos:', e.message);
    }
}

let intervaloLimpiezaActivo = false;
function iniciarLimpiezaAutomaticaFotos() {
    if (intervaloLimpiezaActivo) return;
    intervaloLimpiezaActivo = true;
    setTimeout(limpiarFotosVencidas, 60 * 1000);
    setInterval(limpiarFotosVencidas, 12 * 60 * 60 * 1000);
}

router.iniciarLimpiezaAutomaticaFotos = iniciarLimpiezaAutomaticaFotos;
module.exports = router;