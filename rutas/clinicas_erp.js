const express = require('express');
const router = express.Router();
const {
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
    calcularSaldoCreditosMemoria,
    consumirCreditoIA
} = require('../utilidades/creditos');
const { verificarSesionClinica } = require('../utilidades/auth_clinica');
const { transmitirPdfClinico } = require('../utilidades/pdf_clinico');
const {
    transmitirPdfHistoriaCompleta,
    transmitirPdfHistoriaBlanco
} = require('../utilidades/pdf_historia_completa');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function s(val, def = '') {
    return typeof val === 'string' ? val.trim() : def;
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
// 1. DESCARGAR MODELO EN BLANCO PARA ESFERO (PDF)
//    Disponible siempre (incluso en Solo Lectura)
// ==========================================
router.get('/mi-clinica/historia-clinica-blanco.pdf', verificarSesionClinica, async (req, res) => {
    try {
        await transmitirPdfHistoriaBlanco(res, { clinica: req.clinica });
    } catch (error) {
        console.error('❌ Error generando historia en blanco PDF:', error);
        res.status(500).send('No se pudo generar el formato en blanco.');
    }
});

// ==========================================
// 2. VISTA PRINCIPAL: EXPEDIENTE CLÍNICO (5 SUB-PESTAÑAS)
// ==========================================
router.get('/mi-clinica/paciente/:id/expediente', verificarSesionClinica, async (req, res) => {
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

        // Asegurar sub-objetos en registros creados antes de la ampliación
        historia.motivo_antecedentes = historia.motivo_antecedentes || {};
        historia.alertas_sistemicas = historia.alertas_sistemicas || {};
        historia.examen_extraoral = historia.examen_extraoral || {};
        historia.examen_funcional_atm = historia.examen_funcional_atm || {};
        historia.examen_intraoral = historia.examen_intraoral || {};
        historia.analisis_oclusal = historia.analisis_oclusal || {};
        historia.estudios_cefalometria = historia.estudios_cefalometria || {};
        historia.diagnostico_integral = historia.diagnostico_integral || {};
        historia.cementado = historia.cementado || {};
        historia.retencion_alta = historia.retencion_alta || {};

        const saldoIA = calcularSaldoCreditosMemoria(clinica);
        const doctorDefecto = req.doctorActual
            || doctores.find(d => String(d._id) === String(paciente.doctor_id))
            || doctores.find(d => d.es_principal)
            || doctores[0];

        const alertaErp = req.session.alertaErp || null;
        delete req.session.alertaErp;

        const fotoInicio = (historia.fotos || []).find(f => f.tipo === 'inicio') || null;
        const fotoFinal = (historia.fotos || []).find(f => f.tipo === 'final') || null;
        const subtabsValidos = ['resumen', 'anamnesis', 'intraoral', 'cefalometria', 'fotos'];
        const subtabActiva = subtabsValidos.includes(req.query.subtab) ? req.query.subtab : 'resumen';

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
            subtabActiva,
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
// 3. GUARDAR HISTORIA CLÍNICA COMPLETA (10 MÓDULOS + ODONTOGRAMA)
// ==========================================
router.post('/mi-clinica/paciente/:id/expediente/guardar', verificarSesionClinica, requerirActivoErp, async (req, res) => {
    const subtabRetorno = ['resumen', 'anamnesis', 'intraoral', 'cefalometria', 'fotos'].includes(req.body.subtab_actual)
        ? req.body.subtab_actual : 'resumen';
    try {
        const clinica = req.clinica;
        const b = req.body;
        const paciente = await PacienteClinica.findOne({ _id: req.params.id, clinica_id: clinica._id });
        if (!paciente) return res.redirect('/mi-clinica/panel?tab=pacientes');

        // 1) Actualizar filiación legal del paciente
        const numNuevo = Number(b.numero_paciente || 0);
        if (numNuevo > 0) paciente.numero_paciente = Math.floor(numNuevo);
        if (typeof b.cedula === 'string') paciente.cedula = b.cedula.trim();
        if (typeof b.sexo === 'string') paciente.sexo = b.sexo.trim();
        if (typeof b.ocupacion === 'string') paciente.ocupacion = b.ocupacion.trim();
        if (typeof b.contacto_emergencia === 'string') paciente.contacto_emergencia = b.contacto_emergencia.trim();
        if (typeof b.nombre_representante === 'string') paciente.nombre_representante = b.nombre_representante.trim();
        if (typeof b.fecha_nacimiento === 'string') paciente.fecha_nacimiento = b.fecha_nacimiento.trim();

        const estadoTrat = ['valoracion', 'activo', 'retencion', 'finalizado'].includes(b.estado_tratamiento)
            ? b.estado_tratamiento : 'activo';
        if (estadoTrat === 'finalizado') paciente.estado = 'finalizado';
        else if (estadoTrat === 'activo' || estadoTrat === 'retencion') paciente.estado = 'en_tratamiento';
        await paciente.save();

        // 2) Odontograma seguro
        let odontograma = {};
        if (b.odontograma_json) {
            try {
                const parsed = JSON.parse(b.odontograma_json);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) odontograma = parsed;
            } catch (e) {}
        }

        // 3) Ventana de cortesía 30 días para fotos si finalizó
        const histPrev = await HistoriaClinica.findOne({ clinica_id: clinica._id, paciente_id: paciente._id })
            .select('fecha_borrado_fotos_programado')
            .lean();
        let fechaAlta = null;
        let fechaBorrado = null;
        if (estadoTrat === 'finalizado') {
            fechaAlta = new Date();
            fechaBorrado = histPrev?.fecha_borrado_fotos_programado
                ? histPrev.fecha_borrado_fotos_programado
                : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        }

        const chk = (name) => b[name] === '1';

        await HistoriaClinica.findOneAndUpdate(
            { clinica_id: clinica._id, paciente_id: paciente._id },
            {
                $set: {
                    alergias: s(b.alergias, 'Ninguna conocida'),
                    antecedentes_medicos: s(b.antecedentes_medicos),
                    medicacion_actual: s(b.medicacion_actual),
                    maloclusion: s(b.maloclusion, 'Clase I'),
                    sistema_brackets: s(b.sistema_brackets),
                    prescripcion_slot: s(b.prescripcion_slot, '.022 FACE'),
                    fecha_inicio_tratamiento: s(b.fecha_inicio_tratamiento),
                    duracion_estimada_meses: Math.max(1, Math.min(60, Number(b.duracion_estimada_meses || 18))),
                    estado_tratamiento: estadoTrat,
                    fecha_alta_tratamiento: fechaAlta,
                    fecha_borrado_fotos_programado: fechaBorrado,
                    enlace_drive_externo: s(b.enlace_drive_externo),
                    diagnostico_plan: s(b.diagnostico_plan),
                    odontograma_notas: odontograma,

                    motivo_antecedentes: {
                        motivo_textual: s(b.m1_motivo_textual),
                        ortodoncia_previa: s(b.m1_ortodoncia_previa, 'No'),
                        detalle_ortodoncia_previa: s(b.m1_detalle_ortodoncia_previa),
                        traumatismo_dental: s(b.m1_traumatismo_dental, 'No'),
                        detalle_traumatismo: s(b.m1_detalle_traumatismo),
                        extracciones_previas: s(b.m1_extracciones_previas),
                        frecuencia_cepillado: s(b.m1_frecuencia_cepillado, '3 veces/día'),
                        ultima_profilaxis: s(b.m1_ultima_profilaxis)
                    },
                    alertas_sistemicas: {
                        alergia_latex: chk('m2_alergia_latex'),
                        alergia_niquel: chk('m2_alergia_niquel'),
                        alergia_anestesicos: chk('m2_alergia_anestesicos'),
                        diabetes: chk('m2_diabetes'),
                        coagulacion: chk('m2_coagulacion'),
                        cardiopatia: chk('m2_cardiopatia'),
                        asma_rinitis: chk('m2_asma_rinitis'),
                        epilepsia: chk('m2_epilepsia'),
                        osteoporosis: chk('m2_osteoporosis'),
                        embarazo: chk('m2_embarazo'),
                        bifosfonatos: chk('m2_bifosfonatos'),
                        corticoides: chk('m2_corticoides'),
                        anticoagulantes: chk('m2_anticoagulantes'),
                        estiron_puberal: s(b.m2_estiron_puberal, 'No aplica / Adulto')
                    },
                    examen_extraoral: {
                        biotipo_facial: s(b.m3_biotipo_facial, 'Mesofacial'),
                        simetria_facial: s(b.m3_simetria_facial, 'Simétrico'),
                        tercio_inferior: s(b.m3_tercio_inferior, 'Normal'),
                        sellado_labial: s(b.m3_sellado_labial, 'Competente'),
                        perfil_facial: s(b.m3_perfil_facial, 'Recto'),
                        angulo_nasolabial: s(b.m3_angulo_nasolabial, 'Normal (90°-110°)'),
                        linea_e_labio_sup: s(b.m3_linea_e_labio_sup, 'Normal'),
                        linea_e_labio_inf: s(b.m3_linea_e_labio_inf, 'Normal'),
                        exposicion_gingival: s(b.m3_exposicion_gingival, 'Normal'),
                        arco_sonrisa: s(b.m3_arco_sonrisa, 'Consonante'),
                        corredores_bucales: s(b.m3_corredores_bucales, 'Normales'),
                        linea_media_facial: s(b.m3_linea_media_facial, 'Coincidente')
                    },
                    examen_funcional_atm: {
                        respiracion: s(b.m4_respiracion, 'Nasal'),
                        deglucion: s(b.m4_deglucion, 'Normal'),
                        habitos: s(b.m4_habitos, 'Ninguno referido'),
                        bruxismo: s(b.m4_bruxismo, 'No'),
                        atm_ruidos: s(b.m4_atm_ruidos, 'Sin ruidos'),
                        atm_dolor: s(b.m4_atm_dolor, 'Sin dolor'),
                        apertura_maxima_mm: s(b.m4_apertura_maxima_mm),
                        patron_apertura: s(b.m4_patron_apertura, 'Recto'),
                        discrepancia_rc_mic: s(b.m4_discrepancia_rc_mic, 'No'),
                        detalle_rc_mic: s(b.m4_detalle_rc_mic)
                    },
                    examen_intraoral: {
                        tipo_denticion: s(b.m5_tipo_denticion, 'Permanente'),
                        higiene_oral: s(b.m5_higiene_oral, 'Buena'),
                        biotipo_gingival: s(b.m5_biotipo_gingival, 'Grueso'),
                        inflamacion_sangrado: s(b.m5_inflamacion_sangrado, 'Ausente'),
                        recesiones_gingivales: s(b.m5_recesiones_gingivales, 'Ninguna'),
                        tejidos_blandos_frenillos: s(b.m5_tejidos_blandos_frenillos, 'Sin hallazgos patológicos'),
                        amigdalas: s(b.m5_amigdalas, 'Normales')
                    },
                    analisis_oclusal: {
                        molar_der: s(b.m6_molar_der, 'Clase I'),
                        molar_izq: s(b.m6_molar_izq, 'Clase I'),
                        canina_der: s(b.m6_canina_der, 'Clase I'),
                        canina_izq: s(b.m6_canina_izq, 'Clase I'),
                        overjet_mm: s(b.m6_overjet_mm),
                        overbite_mm: s(b.m6_overbite_mm),
                        mordida_vertical: s(b.m6_mordida_vertical, 'Normal'),
                        curva_spee: s(b.m6_curva_spee, 'Plana / Normal'),
                        mordida_cruzada: s(b.m6_mordida_cruzada, 'Ausente'),
                        linea_media_sup: s(b.m6_linea_media_sup, 'Centrada'),
                        linea_media_inf: s(b.m6_linea_media_inf, 'Centrada'),
                        discrepancia_sup_mm: s(b.m6_discrepancia_sup_mm),
                        discrepancia_inf_mm: s(b.m6_discrepancia_inf_mm),
                        bolton_anterior: s(b.m6_bolton_anterior, 'Normal'),
                        bolton_total: s(b.m6_bolton_total, 'Normal')
                    },
                    estudios_cefalometria: {
                        fecha_panoramica: s(b.m7_fecha_panoramica),
                        estado_radicular: s(b.m7_estado_radicular, 'Normal'),
                        crestas_oseas: s(b.m7_crestas_oseas, 'Normales'),
                        terceros_molares: s(b.m7_terceros_molares),
                        hallazgos_panoramica: s(b.m7_hallazgos_panoramica),
                        sna: s(b.m7_sna),
                        snb: s(b.m7_snb),
                        anb: s(b.m7_anb),
                        wits: s(b.m7_wits),
                        fma: s(b.m7_fma),
                        eje_facial: s(b.m7_eje_facial),
                        u1_sn: s(b.m7_u1_sn),
                        impa: s(b.m7_impa),
                        interincisivo: s(b.m7_interincisivo),
                        cvm_estadio: s(b.m7_cvm_estadio, 'No evaluado'),
                        estudios_adjuntos: s(b.m7_estudios_adjuntos)
                    },
                    diagnostico_integral: {
                        esqueletal: s(b.m8_esqueletal),
                        dental: s(b.m8_dental),
                        funcional: s(b.m8_funcional),
                        periodontal_estetico: s(b.m8_periodontal_estetico),
                        manejo_espacio: s(b.m8_manejo_espacio, 'Sin extracciones'),
                        piezas_extraccion: s(b.m8_piezas_extraccion),
                        tipo_anclaje: s(b.m8_tipo_anclaje, 'Moderado'),
                        auxiliares: s(b.m8_auxiliares),
                        interconsultas: s(b.m8_interconsultas),
                        pronostico: s(b.m8_pronostico, 'Favorable'),
                        plan_retencion_previsto: s(b.m8_plan_retencion_previsto)
                    },
                    cementado: {
                        fecha_sup: s(b.m9_fecha_sup),
                        fecha_inf: s(b.m9_fecha_inf),
                        adhesivo_resina: s(b.m9_adhesivo_resina),
                        altura_brackets: s(b.m9_altura_brackets, 'Estándar FACE / MBT'),
                        tubos_bandas: s(b.m9_tubos_bandas)
                    },
                    retencion_alta: {
                        rx_final_paralelismo: s(b.m10_rx_final_paralelismo, 'Pendiente'),
                        objetivos_cumplidos: s(b.m10_objetivos_cumplidos),
                        retenedor_sup: s(b.m10_retenedor_sup),
                        retenedor_inf: s(b.m10_retenedor_inf),
                        fecha_entrega_retenedores: s(b.m10_fecha_entrega_retenedores),
                        control_1m: s(b.m10_control_1m),
                        control_3m: s(b.m10_control_3m),
                        control_6m: s(b.m10_control_6m),
                        control_12m: s(b.m10_control_12m)
                    },
                    fecha_actualizacion: new Date()
                }
            },
            { upsert: true }
        );

        req.session.alertaErp = {
            tipo: 'ok',
            texto: estadoTrat === 'finalizado'
                ? '✅ Historia clínica completa guardada. Tratamiento FINALIZADO: las 2 fotos se conservarán 30 días para descarga.'
                : '✅ Historia clínica de ortodoncia actualizada correctamente.'
        };
        res.redirect(`/mi-clinica/paciente/${paciente._id}/expediente?subtab=${subtabRetorno}`);
    } catch (error) {
        console.error('❌ Error guardando expediente:', error);
        req.session.alertaErp = { tipo: 'error', texto: 'No se pudo guardar la historia clínica.' };
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente?subtab=${subtabRetorno}`);
    }
});

// ==========================================
// 4. DESCARGAR PDF DE HISTORIA CLÍNICA COMPLETA DEL PACIENTE
// ==========================================
router.get('/mi-clinica/paciente/:id/pdf/historia-completa', verificarSesionClinica, async (req, res) => {
    try {
        const [paciente, historia, doctores] = await Promise.all([
            PacienteClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id }).lean(),
            HistoriaClinica.findOne({ clinica_id: req.clinica._id, paciente_id: req.params.id }).lean(),
            asegurarDoctorPrincipal(req.clinica)
        ]);
        if (!paciente) return res.status(404).send('Paciente no encontrado.');

        const doctor = req.doctorActual
            || doctores.find(d => String(d._id) === String(paciente.doctor_id))
            || doctores.find(d => d.es_principal)
            || doctores[0];

        await transmitirPdfHistoriaCompleta(res, {
            clinica: req.clinica,
            doctor,
            paciente,
            historia: historia || {}
        });
    } catch (error) {
        console.error('❌ Error generando PDF de historia completa:', error);
        res.status(500).send('No se pudo generar el PDF de la historia clínica.');
    }
});

// ==========================================
// 5. EVOLUCIÓN CLÍNICA AMPLIADA + COPILOTO IA
// ==========================================
router.post('/mi-clinica/paciente/:id/evolucion', verificarSesionClinica, requerirActivoErp, async (req, res) => {
    try {
        const procedimiento = s(req.body.procedimiento);
        if (!procedimiento) {
            req.session.alertaErp = { tipo: 'error', texto: 'Escribe el procedimiento realizado en el control.' };
            return res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente?subtab=resumen`);
        }

        const doctorNombre = req.doctorActual
            ? req.doctorActual.nombre
            : s(req.body.doctor_nombre, req.clinica.responsable || req.clinica.nombre);

        await HistoriaClinica.findOneAndUpdate(
            { clinica_id: req.clinica._id, paciente_id: req.params.id },
            {
                $push: {
                    evoluciones: {
                        $each: [{
                            fecha: new Date(),
                            doctor_nombre: doctorNombre,
                            arco_superior: s(req.body.arco_superior),
                            arco_inferior: s(req.body.arco_inferior),
                            mecanica_aplicada: s(req.body.mecanica_aplicada),
                            higiene: s(req.body.higiene, 'Buena'),
                            cooperacion: s(req.body.cooperacion, 'Buena'),
                            brackets_despegados: s(req.body.brackets_despegados),
                            procedimiento,
                            indicaciones_paciente: s(req.body.indicaciones_paciente),
                            proxima_cita_sugerida: s(req.body.proxima_cita_sugerida)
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
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente?subtab=resumen`);
    } catch (error) {
        console.error('❌ Error guardando evolución:', error);
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente?subtab=resumen`);
    }
});

router.post('/mi-clinica/paciente/:id/evolucion-ia', verificarSesionClinica, requerirActivoErp, async (req, res) => {
    try {
        const apuntes = s(req.body.apuntes);
        const arcoSup = s(req.body.arco_superior);
        const arcoInf = s(req.body.arco_inferior);
        const mecanica = s(req.body.mecanica_aplicada);
        if (apuntes.length < 3) {
            return res.status(400).json({ ok: false, error: 'Escribe unas palabras clave del control (ej: cambio arco 016 NiTi, cadena 13-23).' });
        }

        const consumo = await consumirCreditoIA(req.clinica);
        if (!consumo.permitido) {
            return res.status(403).json({ ok: false, error: consumo.motivo });
        }

        const prompt = `Eres un asistente clínico experto en ortodoncia. Convierte estos apuntes rápidos del doctor en una evolución clínica formal breve y en indicaciones claras para el paciente.
Apuntes: "${apuntes}"
Arco superior: "${arcoSup || 'N/A'}" | Arco inferior: "${arcoInf || 'N/A'}" | Mecánica: "${mecanica || 'N/A'}"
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
// 6. SUBIR Y ELIMINAR 2 FOTOS CLÍNICAS
// ==========================================
router.post('/mi-clinica/paciente/:id/foto', verificarSesionClinica, requerirActivoErp, manejarSubidaImagen('foto_archivo'), async (req, res) => {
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
                etiqueta: s(req.body.etiqueta, tipo === 'inicio' ? 'Foto de llegada' : 'Foto final'),
                visible_paciente: req.body.visible_paciente !== '0',
                fecha: new Date()
            };
        } else {
            historia.fotos.push({
                tipo,
                url: subida.url,
                public_id: subida.public_id,
                etiqueta: s(req.body.etiqueta, tipo === 'inicio' ? 'Foto de llegada' : 'Foto final'),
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

router.post('/mi-clinica/paciente/:id/foto/:tipo/eliminar', verificarSesionClinica, requerirActivoErp, async (req, res) => {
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
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente?subtab=fotos`);
    } catch (e) {
        res.redirect(`/mi-clinica/paciente/${req.params.id}/expediente?subtab=fotos`);
    }
});

// ==========================================
// 7. GENERAR PDFs RÁPIDOS FIRMADOS (RECETA, CERTIFICADO, ORDEN)
// ==========================================
router.post('/mi-clinica/paciente/:id/pdf/:tipo', verificarSesionClinica, async (req, res) => {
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
                contenido: s(req.body.contenido),
                indicaciones: s(req.body.indicaciones),
                motivo: s(req.body.motivo),
                horario_atencion: s(req.body.horario_atencion),
                reposo: s(req.body.reposo),
                estudios: estudios.map(x => s(x)).filter(Boolean)
            }
        });
    } catch (error) {
        console.error('❌ Error generando PDF clínico:', error);
        res.status(500).send('No se pudo generar el documento PDF.');
    }
});

// ==========================================
// 8. FIRMA Y SELLO PRECARGADOS DEL DOCTOR (/mi-clinica/mi-firma)
// ==========================================
router.get('/mi-clinica/mi-firma', verificarSesionClinica, async (req, res) => {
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
                        <p class="text-xs text-slate-500 mt-0.5">Aparecerá automáticamente en historias clínicas, recetas, certificados, órdenes y cotizaciones PDF.</p>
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
                    </div>

                    <div class="flex justify-end gap-3 pt-2">
                        <button type="button" id="btnGuardarFirma" onclick="guardarFirma()" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase px-6 py-3 rounded-xl shadow transition">💾 Guardar Firma y Registro</button>
                    </div>
                </div>
            </div>

            <script>
                const canvas = document.getElementById('padFirma');
                const ctx = canvas.getContext('2d');
                ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.strokeStyle = '#0B1120';
                let dibujando = false, hayTrazo = false;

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
                            const ratio = Math.min(500 / img.width, 180 / img.height, 1);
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

router.post('/mi-clinica/mi-firma/guardar', verificarSesionClinica, requerirActivoErp, manejarSubidaImagen('firma_archivo'), async (req, res) => {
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

router.post('/mi-clinica/mi-firma/eliminar', verificarSesionClinica, requerirActivoErp, async (req, res) => {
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
// 9. LIMPIEZA AUTOMÁTICA DE FOTOS TRAS 30 DÍAS DE ALTA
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
