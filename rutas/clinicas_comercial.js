const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const {
    PacienteClinica,
    HistoriaClinica,
    PlanPagoPaciente,
    CotizacionClinica,
    ConsentimientoClinica,
    generarTokenPortal,
    obtenerSiguienteNumeroPaciente
} = require('../modelos/BaseDatos');
const { asegurarDoctorPrincipal, obtenerAhoraEcuador } = require('../utilidades/agenda');
const {
    normalizarTelefonoEC,
    obtenerUrlBase,
    verificarSesionClinica
} = require('../utilidades/auth_clinica');
const { transmitirPdfCotizacion, transmitirPdfLegal } = require('../utilidades/pdf_comercial');

function requerirActivoComercial(req, res, next) {
    if (req.esSoloLectura && !req.esModoSoporte) {
        req.session.alertaComercial = {
            tipo: 'error',
            texto: '🟡 Modo Solo Lectura: puedes descargar tus PDFs emitidos, pero no crear ni aprobar nuevos documentos.'
        };
        return res.redirect(req.get('referer') || '/mi-clinica/panel');
    }
    next();
}

function validarDataUrlFirma(str) {
    const limpio = String(str || '').trim();
    if (!limpio.startsWith('data:image/png;base64,')) return '';
    if (limpio.length > 180000) return ''; // Tope liviano ~130 KB
    return limpio;
}

// ==========================================
// 1. CENTRO COMERCIAL Y LEGAL DEL PACIENTE
// ==========================================
router.get('/mi-clinica/paciente/:id/documentos', verificarSesionClinica, async (req, res) => {
    try {
        const clinica = req.clinica;
        const filtroPac = { _id: req.params.id, clinica_id: clinica._id };
        if (req.rolClinica === 'doctor') {
            filtroPac.$or = [{ doctor_id: req.doctorActual._id }, { doctor_id: null }];
        }

        const [paciente, doctores, cotizaciones, consentimientos, historia] = await Promise.all([
            PacienteClinica.findOne(filtroPac),
            asegurarDoctorPrincipal(clinica),
            CotizacionClinica.find({ clinica_id: clinica._id, paciente_id: req.params.id })
                .select('-firma_paciente_data')
                .sort({ fecha_creacion: -1 })
                .limit(20)
                .lean(),
            ConsentimientoClinica.find({ clinica_id: clinica._id, paciente_id: req.params.id })
                .select('-firma_paciente_data')
                .sort({ fecha_firma: -1 })
                .limit(20)
                .lean(),
            HistoriaClinica.findOne({ clinica_id: clinica._id, paciente_id: req.params.id })
                .select('sistema_brackets estado_tratamiento')
                .lean()
        ]);

        if (!paciente) return res.redirect('/mi-clinica/panel?tab=pacientes');
        if (!paciente.numero_paciente) {
            paciente.numero_paciente = await obtenerSiguienteNumeroPaciente(clinica._id);
            await paciente.save();
        }

        const doctorDefecto = req.doctorActual
            || doctores.find(d => String(d._id) === String(paciente.doctor_id))
            || doctores.find(d => d.es_principal)
            || doctores[0];

        const alerta = req.session.alertaComercial || null;
        delete req.session.alertaComercial;

        res.render('paciente_comercial', {
            clinica,
            paciente: paciente.toObject(),
            doctores,
            doctorDefecto,
            cotizaciones,
            consentimientos,
            historia: historia || {},
            esAdmin: req.rolClinica === 'admin',
            esSoloLectura: req.esSoloLectura && !req.esModoSoporte,
            alerta,
            baseUrl: obtenerUrlBase(req),
            telPacienteWa: normalizarTelefonoEC(paciente.telefono)
        });
    } catch (error) {
        console.error('❌ Error cargando documentos del paciente:', error);
        res.redirect('/mi-clinica/panel?tab=pacientes');
    }
});

// ==========================================
// 2. CREAR COTIZACIÓN (1 O 2 OPCIONES COMPARATIVAS)
// ==========================================
router.post('/mi-clinica/paciente/:id/cotizacion/crear', verificarSesionClinica, requerirActivoComercial, async (req, res) => {
    try {
        const opciones = [];
        const total1 = Math.max(1, Number(req.body.op1_total || 0));
        const entrada1 = Math.max(0, Math.min(total1, Number(req.body.op1_entrada || 0)));
        const cuotas1 = Math.max(1, Math.min(48, Number(req.body.op1_cuotas || 12)));

        opciones.push({
            nombre: String(req.body.op1_nombre || 'Autoligado Metálico').trim(),
            sistema: String(req.body.op1_sistema || 'Brackets BioQuick Forestadent').trim(),
            duracion_meses: Math.max(1, Math.min(60, Number(req.body.op1_duracion || 18))),
            incluye: String(req.body.op1_incluye || 'Instalación completa, controles mensuales y seguimiento clínico.').trim(),
            valor_total: total1,
            entrada_inicial: entrada1,
            numero_cuotas: cuotas1,
            valor_cuota: Number(((total1 - entrada1) / cuotas1).toFixed(2))
        });

        const total2 = Number(req.body.op2_total || 0);
        if (req.body.op2_nombre && total2 > 0) {
            const entrada2 = Math.max(0, Math.min(total2, Number(req.body.op2_entrada || 0)));
            const cuotas2 = Math.max(1, Math.min(48, Number(req.body.op2_cuotas || 12)));
            opciones.push({
                nombre: String(req.body.op2_nombre).trim(),
                sistema: String(req.body.op2_sistema || 'Sistema Estético / Alineadores').trim(),
                duracion_meses: Math.max(1, Math.min(60, Number(req.body.op2_duracion || 18))),
                incluye: String(req.body.op2_incluye || 'Instalación completa, controles mensuales y retenedores finales.').trim(),
                valor_total: total2,
                entrada_inicial: entrada2,
                numero_cuotas: cuotas2,
                valor_cuota: Number(((total2 - entrada2) / cuotas2).toFixed(2))
            });
        }

        const codigo = `COT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const doctorId = req.doctorActual?._id || req.body.doctor_id || null;

        await new CotizacionClinica({
            clinica_id: req.clinica._id,
            paciente_id: req.params.id,
            doctor_id: doctorId,
            codigo_documento: codigo,
            titulo: String(req.body.titulo || 'Presupuesto de Ortodoncia').trim(),
            opciones,
            vigencia_dias: Math.max(1, Math.min(90, Number(req.body.vigencia_dias || 15))),
            estado: 'enviada'
        }).save();

        req.session.alertaComercial = { tipo: 'ok', texto: `✅ Cotización ${codigo} creada. Ya puedes ver el PDF con firma del doctor o aprobarla en recepción.` };
    } catch (e) {
        console.error('❌ Error creando cotización:', e);
        req.session.alertaComercial = { tipo: 'error', texto: 'No se pudo crear la cotización.' };
    }
    res.redirect(`/mi-clinica/paciente/${req.params.id}/documentos`);
});

// ==========================================
// 3. APROBAR COTIZACIÓN -> CREA PLAN DE PAGOS + ACTIVA HISTORIA EN 1 CLIC
// ==========================================
router.post('/mi-clinica/cotizacion/:cotId/aprobar', verificarSesionClinica, requerirActivoComercial, async (req, res) => {
    try {
        const cot = await CotizacionClinica.findOne({ _id: req.params.cotId, clinica_id: req.clinica._id });
        if (!cot) return res.redirect('/mi-clinica/panel?tab=pacientes');

        const idx = Number(req.body.opcion_idx || 0);
        const opcion = cot.opciones[idx] || cot.opciones[0];
        if (!opcion) return res.redirect(`/mi-clinica/paciente/${cot.paciente_id}/documentos`);

        const firmaPac = validarDataUrlFirma(req.body.firma_paciente_data);
        cot.estado = 'aprobada';
        cot.opcion_aprobada_idx = idx;
        if (firmaPac) cot.firma_paciente_data = firmaPac;
        cot.fecha_aprobacion = new Date();
        await cot.save();

        // 1) Asegurar ficha y activar estado en tratamiento
        const paciente = await PacienteClinica.findOne({ _id: cot.paciente_id, clinica_id: req.clinica._id });
        if (paciente) {
            if (!paciente.token_portal) paciente.token_portal = generarTokenPortal();
            if (!paciente.numero_paciente) paciente.numero_paciente = await obtenerSiguienteNumeroPaciente(req.clinica._id);
            paciente.estado = 'en_tratamiento';
            await paciente.save();
        }

        // 2) Crear / actualizar Plan de Pagos automático
        const diaPago = Math.max(1, Math.min(28, Number(req.body.dia_pago_mensual || 5)));
        const updatePlan = {
            $set: {
                concepto: `${opcion.nombre} (${opcion.sistema})`,
                valor_total: opcion.valor_total,
                entrada_inicial: opcion.entrada_inicial,
                numero_cuotas: opcion.numero_cuotas,
                valor_cuota_mensual: opcion.valor_cuota,
                dia_pago_mensual: diaPago
            }
        };
        if (req.body.registrar_entrada_abono === '1' && opcion.entrada_inicial > 0) {
            updatePlan.$push = {
                abonos: {
                    fecha: new Date(),
                    monto: opcion.entrada_inicial,
                    metodo: String(req.body.metodo_entrada || 'Efectivo'),
                    referencia: `Entrada Cotización ${cot.codigo_documento}`,
                    doctor_id: cot.doctor_id || req.doctorActual?._id || null,
                    registrado_por: req.doctorActual ? req.doctorActual.nombre : (req.clinica.responsable || req.clinica.nombre)
                }
            };
        }

        const hoyStr = obtenerAhoraEcuador().fechaStr;
        await Promise.all([
            PlanPagoPaciente.findOneAndUpdate(
                { clinica_id: req.clinica._id, paciente_id: cot.paciente_id },
                updatePlan,
                { upsert: true }
            ),
            HistoriaClinica.findOneAndUpdate(
                { clinica_id: req.clinica._id, paciente_id: cot.paciente_id },
                {
                    $set: {
                        sistema_brackets: opcion.sistema || opcion.nombre,
                        duracion_estimada_meses: opcion.duracion_meses || 18,
                        estado_tratamiento: 'activo',
                        fecha_actualizacion: new Date()
                    },
                    $setOnInsert: { fecha_inicio_tratamiento: hoyStr }
                },
                { upsert: true }
            )
        ]);

        req.session.alertaComercial = {
            tipo: 'ok',
            texto: `✅ Cotización ${cot.codigo_documento} aprobada (${opcion.nombre}). Se creó automáticamente su Plan de Pagos y se activó su Historia Clínica.`
        };
        res.redirect(`/mi-clinica/paciente/${cot.paciente_id}/documentos`);
    } catch (e) {
        console.error('❌ Error aprobando cotización:', e);
        res.redirect('/mi-clinica/panel?tab=pacientes');
    }
});

router.get('/mi-clinica/cotizacion/:cotId/pdf', verificarSesionClinica, async (req, res) => {
    try {
        const cotizacion = await CotizacionClinica.findOne({ _id: req.params.cotId, clinica_id: req.clinica._id }).lean();
        if (!cotizacion) return res.status(404).send('Cotización no encontrada.');

        const [paciente, doctores] = await Promise.all([
            PacienteClinica.findOne({ _id: cotizacion.paciente_id, clinica_id: req.clinica._id }).lean(),
            asegurarDoctorPrincipal(req.clinica)
        ]);
        const doctor = doctores.find(d => String(d._id) === String(cotizacion.doctor_id)) || doctores.find(d => d.es_principal) || doctores[0];

        await transmitirPdfCotizacion(res, { clinica: req.clinica, doctor, paciente, cotizacion });
    } catch (e) {
        console.error('❌ Error PDF cotización:', e);
        res.status(500).send('Error generando PDF de cotización.');
    }
});

// ==========================================
// 4. FIRMAR CONSENTIMIENTO INFORMADO O ACTA DE ALTA + PDF
// ==========================================
router.post('/mi-clinica/paciente/:id/consentimiento/firmar', verificarSesionClinica, requerirActivoComercial, async (req, res) => {
    try {
        const tipo = req.body.tipo === 'acta_alta_retenedores' ? 'acta_alta_retenedores' : 'consentimiento_ortodoncia';
        const firmanteNombre = String(req.body.firmante_nombre || '').trim();
        const firmanteCedula = String(req.body.firmante_cedula || '').trim();
        const firmaData = validarDataUrlFirma(req.body.firma_paciente_data);

        if (!firmanteNombre || !firmaData) {
            req.session.alertaComercial = { tipo: 'error', texto: 'Ingresa el nombre del firmante y traza la firma en pantalla.' };
            return res.redirect(`/mi-clinica/paciente/${req.params.id}/documentos`);
        }

        const codigo = `${tipo === 'acta_alta_retenedores' ? 'ALT' : 'CON'}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const doctorId = req.doctorActual?._id || req.body.doctor_id || null;

        await new ConsentimientoClinica({
            clinica_id: req.clinica._id,
            paciente_id: req.params.id,
            doctor_id: doctorId,
            tipo,
            codigo_documento: codigo,
            firmante_nombre: firmanteNombre,
            firmante_cedula: firmanteCedula,
            firma_paciente_data: firmaData
        }).save();

        // Si es Acta de Alta y el doctor marcó finalizar, activa la ventana de 30 días de limpieza de fotos
        if (tipo === 'acta_alta_retenedores' && req.body.marcar_finalizado === '1') {
            const fechaBorrado = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
            await Promise.all([
                PacienteClinica.updateOne({ _id: req.params.id, clinica_id: req.clinica._id }, { $set: { estado: 'finalizado' } }),
                HistoriaClinica.findOneAndUpdate(
                    { clinica_id: req.clinica._id, paciente_id: req.params.id },
                    { $set: { estado_tratamiento: 'finalizado', fecha_alta_tratamiento: new Date(), fecha_borrado_fotos_programado: fechaBorrado } },
                    { upsert: true }
                )
            ]);
        }

        req.session.alertaComercial = { tipo: 'ok', texto: `✅ Documento legal ${codigo} firmado y archivado en PDF.` };
    } catch (e) {
        console.error('❌ Error firmando consentimiento:', e);
        req.session.alertaComercial = { tipo: 'error', texto: 'No se pudo guardar la firma.' };
    }
    res.redirect(`/mi-clinica/paciente/${req.params.id}/documentos`);
});

router.get('/mi-clinica/consentimiento/:consId/pdf', verificarSesionClinica, async (req, res) => {
    try {
        const consentimiento = await ConsentimientoClinica.findOne({ _id: req.params.consId, clinica_id: req.clinica._id }).lean();
        if (!consentimiento) return res.status(404).send('Documento no encontrado.');

        const [paciente, historia, doctores] = await Promise.all([
            PacienteClinica.findOne({ _id: consentimiento.paciente_id, clinica_id: req.clinica._id }).lean(),
            HistoriaClinica.findOne({ clinica_id: req.clinica._id, paciente_id: consentimiento.paciente_id }).select('sistema_brackets').lean(),
            asegurarDoctorPrincipal(req.clinica)
        ]);
        const doctor = doctores.find(d => String(d._id) === String(consentimiento.doctor_id)) || doctores.find(d => d.es_principal) || doctores[0];

        await transmitirPdfLegal(res, { clinica: req.clinica, doctor, paciente, historia, consentimiento });
    } catch (e) {
        console.error('❌ Error PDF legal:', e);
        res.status(500).send('Error generando PDF legal.');
    }
});

module.exports = router;