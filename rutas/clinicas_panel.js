const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const {
    Clinica,
    DoctorClinica,
    PacienteClinica,
    CitaClinica,
    BloqueoAgenda,
    HistoriaClinica,
    Producto,
    Solicitud,
    hashPassword,
    verificarPassword,
    generarPasswordTemporal,
    obtenerSiguienteNumeroPaciente
} = require('../modelos/BaseDatos');
const {
    cloudinaryEstaConfigurado,
    manejarSubidaImagen,
    subirImagenCloudinary,
    eliminarImagenCloudinary
} = require('../utilidades/cloudinary');
const {
    obtenerAhoraEcuador,
    formatearFechaBonita,
    crearUsuarioLimpio,
    asegurarDoctorPrincipal,
    agendarCitaPendiente
} = require('../utilidades/agenda');
const {
    obtenerEstadoCuentaNormalizado,
    obtenerConfigGlobal,
    calcularSaldoCreditosMemoria
} = require('../utilidades/creditos');
const {
    normalizarTelefonoEC,
    obtenerUrlBase,
    obtenerWhatsAppForestadent,
    verificarSesionClinica,
    soloAdminClinica,
    requerirCuentaActiva
} = require('../utilidades/auth_clinica');

// ==========================================
// 1. LOGIN, LOGOUT Y SALIDA DE SOPORTE
// ==========================================
router.get('/mi-clinica/login', (req, res) => {
    if (req.session && req.session.clinicaId) return res.redirect('/mi-clinica/panel');
    res.render('clinica_login', { msg: req.query.msg || '' });
});

router.post('/mi-clinica/login', async (req, res) => {
    try {
        const usuario = (req.body.usuario || '').trim().toLowerCase();
        const password = req.body.password || '';

        const clinica = await Clinica.findOne({ usuario_acceso: usuario });
        if (clinica && verificarPassword(password, clinica.password_hash)) {
            if (obtenerEstadoCuentaNormalizado(clinica) === 'bloqueado') {
                return res.redirect('/mi-clinica/login?msg=Tu+cuenta+est%C3%A1+suspendida.+Contacta+a+Forestadent+Ecuador.');
            }
            req.session.clinicaId = clinica._id.toString();
            req.session.clinicaRol = 'admin';
            req.session.doctorId = null;
            req.session.modoSoporteClinica = false;
            return res.redirect(clinica.debe_cambiar_password ? '/mi-clinica/cambiar-clave' : '/mi-clinica/panel');
        }

        const doctor = await DoctorClinica.findOne({ usuario_acceso: usuario });
        if (doctor && verificarPassword(password, doctor.password_hash)) {
            if (!doctor.activo) {
                return res.redirect('/mi-clinica/login?msg=Tu+usuario+de+doctor+est%C3%A1+pausado.');
            }
            const clinicaPadre = await Clinica.findById(doctor.clinica_id);
            if (!clinicaPadre || obtenerEstadoCuentaNormalizado(clinicaPadre) === 'bloqueado') {
                return res.redirect('/mi-clinica/login?msg=La+cl%C3%ADnica+asociada+se+encuentra+suspendida.');
            }
            req.session.clinicaId = clinicaPadre._id.toString();
            req.session.clinicaRol = 'doctor';
            req.session.doctorId = doctor._id.toString();
            req.session.modoSoporteClinica = false;
            return res.redirect(doctor.debe_cambiar_password ? '/mi-clinica/cambiar-clave' : '/mi-clinica/panel');
        }

        return res.redirect('/mi-clinica/login?msg=Usuario+o+contrase%C3%B1a+incorrectos');
    } catch (error) {
        console.error('❌ Error login clínica/doctor:', error);
        res.redirect('/mi-clinica/login?msg=Error+iniciando+sesi%C3%B3n');
    }
});

router.get('/mi-clinica/logout', (req, res) => {
    delete req.session.clinicaId;
    delete req.session.clinicaRol;
    delete req.session.doctorId;
    delete req.session.modoSoporteClinica;
    res.redirect('/mi-clinica/login');
});

router.get('/mi-clinica/salir-soporte', (req, res) => {
    delete req.session.clinicaId;
    delete req.session.clinicaRol;
    delete req.session.doctorId;
    delete req.session.modoSoporteClinica;
    res.redirect('/admin/clinicas');
});

// ==========================================
// 2. CAMBIO DE CONTRASEÑA
// ==========================================
router.get('/mi-clinica/cambiar-clave', verificarSesionClinica, (req, res) => {
    const esDoctor = req.rolClinica === 'doctor';
    res.render('clinica_cambiar_clave', {
        clinica: req.clinica,
        nombreMostrar: esDoctor ? req.doctorActual.nombre : (req.clinica.responsable || req.clinica.nombre),
        esObligatorio: esDoctor ? req.doctorActual.debe_cambiar_password : req.clinica.debe_cambiar_password,
        err: req.query.err || ''
    });
});

router.post('/mi-clinica/cambiar-clave', verificarSesionClinica, async (req, res) => {
    try {
        const nueva = (req.body.nueva_password || '').trim();
        const confirmar = (req.body.confirmar_password || '').trim();
        if (nueva.length < 6) return res.redirect('/mi-clinica/cambiar-clave?err=M%C3%ADnimo+6+caracteres');
        if (nueva !== confirmar) return res.redirect('/mi-clinica/cambiar-clave?err=Las+contrase%C3%B1as+no+coinciden');

        if (req.rolClinica === 'doctor') {
            req.doctorActual.password_hash = hashPassword(nueva);
            req.doctorActual.debe_cambiar_password = false;
            await req.doctorActual.save();
        } else {
            req.clinica.password_hash = hashPassword(nueva);
            req.clinica.debe_cambiar_password = false;
            await req.clinica.save();
        }
        res.redirect('/mi-clinica/panel?ok=clave');
    } catch (error) {
        res.redirect('/mi-clinica/cambiar-clave?err=No+se+pudo+guardar+la+clave');
    }
});

// ==========================================
// 3. KIT QR PNG Y EXPORTAR CSV PACIENTES
// ==========================================
router.get('/mi-clinica/qr.png', verificarSesionClinica, (req, res) => {
    try {
        const urlPublica = `${obtenerUrlBase(req)}/c/${req.clinica.slug}`;
        res.setHeader('Content-Type', 'image/png');
        if (req.query.download === '1') {
            res.setHeader('Content-Disposition', `attachment; filename="QR_${req.clinica.slug}.png"`);
        }
        QRCode.toFileStream(res, urlPublica, { width: 500, margin: 2, color: { dark: '#0B1120', light: '#FFFFFF' } });
    } catch (e) {
        res.status(500).send('Error generando QR');
    }
});

router.get('/mi-clinica/pacientes/exportar-csv', verificarSesionClinica, async (req, res) => {
    try {
        const filtro = { clinica_id: req.clinica._id };
        if (req.rolClinica === 'doctor') {
            filtro.$or = [{ doctor_id: req.doctorActual._id }, { doctor_id: null }];
        }
        const pacientes = await PacienteClinica.find(filtro)
            .select('numero_paciente nombre cedula telefono canal estado motivo notas fecha')
            .sort({ ultima_interaccion: -1 })
            .lean();

        const limpiar = (v) => `"${String(v || '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
        const lineas = [['N_Paciente', 'Nombre', 'Cedula', 'Telefono', 'Canal', 'Estado', 'Motivo', 'Notas', 'Fecha_Registro'].join(';')];

        for (const p of pacientes) {
            lineas.push([
                p.numero_paciente || '',
                limpiar(p.nombre),
                limpiar(p.cedula),
                limpiar(p.telefono),
                limpiar(p.canal || 'web_ia'),
                limpiar(p.estado || 'nuevo'),
                limpiar(p.motivo),
                limpiar(p.notas),
                p.fecha ? new Date(p.fecha).toISOString().slice(0, 10) : ''
            ].join(';'));
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="Pacientes_${req.clinica.slug}.csv"`);
        res.send('\uFEFF' + lineas.join('\r\n'));
    } catch (error) {
        res.status(500).send('Error exportando CSV.');
    }
});

// ==========================================
// 4. PANEL PRINCIPAL MULTI-ROL (/mi-clinica/panel)
// ==========================================
router.get('/mi-clinica/panel', verificarSesionClinica, async (req, res) => {
    try {
        const c = req.clinica;
        const esAdmin = req.rolClinica === 'admin';
        const doctores = await asegurarDoctorPrincipal(c);
        const mapaDoctores = Object.fromEntries(doctores.map(d => [String(d._id), d]));

        const tabsPermitidos = esAdmin
            ? ['agenda', 'pacientes', 'horario', 'doctores', 'qr', 'insumos', 'config']
            : ['agenda', 'pacientes', 'horario', 'qr', 'insumos'];
        const tabActual = tabsPermitidos.includes(req.query.tab) ? req.query.tab : 'agenda';

        const ahoraEC = obtenerAhoraEcuador();
        const filtroRango = (req.query.rango || 'proximos').trim();
        const filtroDocAgenda = esAdmin ? (req.query.doc || 'todos') : String(req.doctorActual._id);

        const queryCitas = { clinica_id: c._id };
        if (filtroDocAgenda !== 'todos') queryCitas.doctor_id = filtroDocAgenda;
        if (filtroRango === 'hoy') queryCitas.fecha = ahoraEC.fechaStr;
        else if (filtroRango === 'proximos') queryCitas.fecha = { $gte: ahoraEC.fechaStr };
        else if (filtroRango === 'pendientes') queryCitas.estado = 'pendiente_confirmacion';

        const queryPacientes = { clinica_id: c._id };
        if (!esAdmin) queryPacientes.$or = [{ doctor_id: req.doctorActual._id }, { doctor_id: null }];

        const docHorarioId = esAdmin
            ? (req.query.doc_horario || String(doctores[0]._id))
            : String(req.doctorActual._id);
        const docHorario = doctores.find(d => String(d._id) === docHorarioId) || doctores[0];

        const [
            citas,
            totalPendientesConf,
            pacientes,
            bloqueosDoc,
            catalogoProductos,
            cfgGlobal,
            aggFotos
        ] = await Promise.all([
            tabActual === 'agenda'
                ? CitaClinica.find(queryCitas).sort({ fecha: 1, hora_inicio: 1 }).limit(150).lean()
                : Promise.resolve([]),
            CitaClinica.countDocuments({
                clinica_id: c._id,
                estado: 'pendiente_confirmacion',
                ...(esAdmin ? {} : { doctor_id: req.doctorActual._id })
            }),
            tabActual === 'pacientes'
                ? PacienteClinica.find(queryPacientes).sort({ ultima_interaccion: -1, fecha: -1 }).limit(150).lean()
                : Promise.resolve([]),
            tabActual === 'horario'
                ? BloqueoAgenda.find({ clinica_id: c._id, doctor_id: docHorario._id, fecha: { $gte: ahoraEC.fechaStr } }).sort({ fecha: 1 }).lean()
                : Promise.resolve([]),
            tabActual === 'insumos'
                ? Producto.find({ stock_actual: { $gt: 0 } }).select('codigo nombre categoria stock_actual').sort({ categoria: 1, nombre: 1 }).limit(120).lean()
                : Promise.resolve([]),
            obtenerConfigGlobal(),
            HistoriaClinica.aggregate([
                { $match: { clinica_id: c._id } },
                { $project: { n: { $size: { $ifNull: ['$fotos', []] } } } },
                { $group: { _id: null, total: { $sum: '$n' } } }
            ])
        ]);

        const saldoIA = calcularSaldoCreditosMemoria(c);
        const fotosActivas = aggFotos[0]?.total || 0;
        const pctFotos = saldoIA.limite_fotos > 0 ? Math.min(100, Math.round((fotosActivas / saldoIA.limite_fotos) * 100)) : 0;

        const alertaFlash = req.session.alertaPanelClinica || null;
        delete req.session.alertaPanelClinica;
        const credencialDoctor = req.session.ultimaCredencialDoctor || null;
        delete req.session.ultimaCredencialDoctor;
        const pedidoEnviado = req.session.ultimoPedidoForestadent || null;
        delete req.session.ultimoPedidoForestadent;

        const chatsDataJson = tabActual === 'pacientes'
            ? JSON.stringify(pacientes.map(p => ({
                nombre: p.nombre,
                telefono: p.telefono,
                mensajes: Array.isArray(p.mensajes) ? p.mensajes : [],
                resumen: p.resumen_ia || ''
            }))).replace(/</g, '\\u003c')
            : '[]';

        const baseUrl = obtenerUrlBase(req);

        res.render('clinica_panel', {
            c,
            esAdmin,
            tabActual,
            doctores,
            mapaDoctores,
            doctorActual: req.doctorActual,
            nombreUsuarioActivo: esAdmin ? (c.responsable || c.nombre) : req.doctorActual.nombre,
            etiquetaRol: esAdmin ? 'Admin de Clínica' : (req.doctorActual.sillon || 'Doctor'),
            estadoCuenta: req.estadoCuenta,
            esSoloLectura: req.esSoloLectura,
            esModoSoporte: req.esModoSoporte,
            ahoraEC,
            filtroRango,
            filtroDocAgenda,
            docHorario,
            citas,
            totalPendientesConf,
            pacientes,
            chatsDataJson,
            bloqueosDoc,
            catalogoProductos,
            cfgGlobal,
            saldoIA,
            fotosActivas,
            pctFotos,
            urlPublica: `${baseUrl}/c/${c.slug}`,
            urlLogin: `${baseUrl}/mi-clinica/login`,
            webhookClinicasUrl: `${baseUrl}/webhook/clinicas`,
            webhookVerifyToken: process.env.WEBHOOK_CLINICAS_VERIFY_TOKEN || process.env.VERIFY_TOKEN || 'foresta_clinicas_2026',
            waForesta: obtenerWhatsAppForestadent(),
            alertaFlash,
            okQuery: req.query.ok || '',
            errQuery: req.query.err || '',
            credencialDoctor,
            pedidoEnviado,
            formatearFechaBonita,
            normalizarTelefonoEC
        }, (errRender, html) => {
            if (errRender) {
                console.error('❌ Error renderizando clinica_panel.ejs:', errRender);
                return res.status(500).send(`<pre style="padding:20px;font-family:monospace">Error EJS: ${errRender.message}</pre>`);
            }
            res.send(html);
        });
    } catch (error) {
        console.error('❌ Error en /mi-clinica/panel:', error);
        res.status(500).send('Error cargando tu panel.');
    }
});

// ==========================================
// 5. ACCIONES DE AGENDA, HORARIOS Y BLOQUEOS
// ==========================================
router.post('/mi-clinica/cita/crear', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const doctorId = req.rolClinica === 'doctor' ? req.doctorActual._id : req.body.doctor_id;
        const resultado = await agendarCitaPendiente({
            clinica: req.clinica,
            doctorId,
            pacienteNombre: req.body.paciente_nombre,
            pacienteTelefono: normalizarTelefonoEC(req.body.paciente_telefono),
            fecha: req.body.fecha,
            horaInicio: req.body.hora_inicio,
            motivo: req.body.motivo || 'Cita agendada manualmente',
            origen: 'manual'
        });

        if (!resultado.ok) {
            req.session.alertaPanelClinica = { tipo: 'error', texto: resultado.error };
            return res.redirect('/mi-clinica/panel?tab=agenda');
        }

        resultado.cita.estado = 'confirmada';
        await resultado.cita.save();
        req.session.alertaPanelClinica = {
            tipo: 'ok',
            texto: `✅ Cita agendada para ${resultado.cita.paciente_nombre} el ${formatearFechaBonita(resultado.cita.fecha)} a las ${resultado.cita.hora_inicio}.`
        };
        res.redirect('/mi-clinica/panel?tab=agenda');
    } catch (error) {
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo crear la cita.' };
        res.redirect('/mi-clinica/panel?tab=agenda');
    }
});

router.post('/mi-clinica/cita/:id/estado', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const validos = ['pendiente_confirmacion', 'confirmada', 'atendida', 'cancelada'];
        if (!validos.includes(req.body.estado)) return res.redirect('/mi-clinica/panel?tab=agenda');

        const filtro = { _id: req.params.id, clinica_id: req.clinica._id };
        if (req.rolClinica === 'doctor') filtro.doctor_id = req.doctorActual._id;

        await CitaClinica.findOneAndUpdate(filtro, { estado: req.body.estado });
        req.session.alertaPanelClinica = {
            tipo: 'ok',
            texto: req.body.estado === 'cancelada'
                ? '✅ Cita cancelada. El horario quedó liberado automáticamente en tu Asistente IA.'
                : '✅ Estado de la cita actualizado.'
        };
    } catch (e) {}
    res.redirect('/mi-clinica/panel?tab=agenda');
});

router.post('/mi-clinica/horario/guardar', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const targetId = req.rolClinica === 'doctor' ? req.doctorActual._id : req.body.doctor_id;
        let dias = req.body.dias_laborales || [];
        if (!Array.isArray(dias)) dias = [dias];
        const diasNum = dias.map(Number).filter(n => n >= 0 && n <= 6);

        await DoctorClinica.findOneAndUpdate(
            { _id: targetId, clinica_id: req.clinica._id },
            {
                dias_laborales: diasNum.length ? diasNum : [1, 2, 3, 4, 5],
                hora_inicio: req.body.hora_inicio || '09:00',
                hora_fin: req.body.hora_fin || '18:00',
                almuerzo_inicio: req.body.almuerzo_inicio || '13:00',
                almuerzo_fin: req.body.almuerzo_fin || '14:00',
                duracion_cita_min: Number(req.body.duracion_cita_min || 45)
            }
        );

        req.session.alertaPanelClinica = { tipo: 'ok', texto: '✅ Horario actualizado. Tu Asistente IA ya calcula cupos con esta jornada.' };
        res.redirect(`/mi-clinica/panel?tab=horario&doc_horario=${targetId}`);
    } catch (e) {
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'Error guardando el horario.' };
        res.redirect('/mi-clinica/panel?tab=horario');
    }
});

router.post('/mi-clinica/bloqueo/crear', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const targetId = req.rolClinica === 'doctor' ? req.doctorActual._id : req.body.doctor_id;
        const todoElDia = req.body.todo_el_dia === '1';
        await new BloqueoAgenda({
            clinica_id: req.clinica._id,
            doctor_id: targetId,
            fecha: req.body.fecha,
            todo_el_dia: todoElDia,
            hora_inicio: todoElDia ? '00:00' : (req.body.hora_inicio || '09:00'),
            hora_fin: todoElDia ? '23:59' : (req.body.hora_fin || '13:00'),
            motivo: (req.body.motivo || 'Horario bloqueado').trim()
        }).save();

        req.session.alertaPanelClinica = { tipo: 'ok', texto: '✅ Bloqueo guardado en tu agenda.' };
        res.redirect(`/mi-clinica/panel?tab=horario&doc_horario=${targetId}`);
    } catch (e) {
        res.redirect('/mi-clinica/panel?tab=horario');
    }
});

router.post('/mi-clinica/bloqueo/:id/eliminar', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const filtro = { _id: req.params.id, clinica_id: req.clinica._id };
        if (req.rolClinica === 'doctor') filtro.doctor_id = req.doctorActual._id;
        await BloqueoAgenda.findOneAndDelete(filtro);
    } catch (e) {}
    res.redirect(`/mi-clinica/panel?tab=horario&doc_horario=${req.body.doc_horario || ''}`);
});

// ==========================================
// 6. PACIENTES, DOCTORES, PEDIDOS B2B Y CONFIGURACIÓN
// ==========================================
router.post('/mi-clinica/paciente/crear', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const nombre = (req.body.nombre || '').trim();
        const telefono = normalizarTelefonoEC(req.body.telefono);
        const cedula = (req.body.cedula || '').trim();
        if (!nombre || telefono.length < 7) {
            req.session.alertaPanelClinica = { tipo: 'error', texto: 'Ingresa nombre y WhatsApp válido.' };
            return res.redirect('/mi-clinica/panel?tab=pacientes');
        }

        const numPac = await obtenerSiguienteNumeroPaciente(req.clinica._id);
        await new PacienteClinica({
            clinica_id: req.clinica._id,
            clinica_slug: req.clinica.slug,
            doctor_id: req.rolClinica === 'doctor' ? req.doctorActual._id : null,
            numero_paciente: numPac,
            nombre,
            telefono,
            cedula,
            canal: 'manual',
            motivo: (req.body.motivo || 'Registrado manualmente').trim()
        }).save();

        req.session.alertaPanelClinica = { tipo: 'ok', texto: `✅ Paciente ${nombre} agregado (Ficha #${numPac}).` };
    } catch (e) {}
    res.redirect('/mi-clinica/panel?tab=pacientes');
});

router.post('/mi-clinica/paciente/:id/actualizar', verificarSesionClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const validos = ['nuevo', 'contactado', 'agendado', 'en_tratamiento', 'finalizado', 'descartado'];
        const update = {};
        if (validos.includes(req.body.estado)) update.estado = req.body.estado;
        if (typeof req.body.notas === 'string') update.notas = req.body.notas.trim();

        await PacienteClinica.findOneAndUpdate(
            { _id: req.params.id, clinica_id: req.clinica._id },
            { $set: update }
        );
    } catch (e) {}
    res.redirect('/mi-clinica/panel?tab=pacientes');
});

router.post('/mi-clinica/doctores/crear', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const nombre = (req.body.nombre || '').trim();
        if (!nombre) return res.redirect('/mi-clinica/panel?tab=doctores');

        const baseUser = crearUsuarioLimpio(req.body.usuario_acceso || `${nombre}.${req.clinica.slug.slice(0, 8)}`);
        let usuarioFinal = baseUser;
        let cont = 2;
        while (await DoctorClinica.exists({ usuario_acceso: usuarioFinal }) || await Clinica.exists({ usuario_acceso: usuarioFinal })) {
            usuarioFinal = `${baseUser}${cont++}`;
        }

        const passwordTemp = generarPasswordTemporal();
        const telefono = normalizarTelefonoEC(req.body.telefono_whatsapp);
        const sillon = (req.body.sillon || 'Sillón').trim();

        await new DoctorClinica({
            clinica_id: req.clinica._id,
            nombre,
            especialidad: (req.body.especialidad || 'Ortodoncia').trim(),
            sillon,
            telefono_whatsapp: telefono,
            usuario_acceso: usuarioFinal,
            password_hash: hashPassword(passwordTemp),
            debe_cambiar_password: true,
            activo: true
        }).save();

        const urlLogin = `${obtenerUrlBase(req)}/mi-clinica/login`;
        req.session.ultimaCredencialDoctor = {
            nombre, sillon, telefono, usuario: usuarioFinal, passwordTemp,
            mensajeWa: `¡Hola ${nombre}! Ya activamos tu mini-panel de agenda en *${req.clinica.nombre}* (${sillon}).\n\n🔐 Ingreso: ${urlLogin}\n👤 Usuario: ${usuarioFinal}\n🔑 Clave temporal: ${passwordTemp}\n\nAl entrar te pedirá crear tu contraseña personal.`
        };
    } catch (e) {
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo crear el doctor.' };
    }
    res.redirect('/mi-clinica/panel?tab=doctores');
});

router.post('/mi-clinica/doctores/:id/estado', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const doc = await DoctorClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id });
        if (doc) { doc.activo = !doc.activo; await doc.save(); }
    } catch (e) {}
    res.redirect('/mi-clinica/panel?tab=doctores');
});

router.post('/mi-clinica/doctores/:id/reset-clave', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const doc = await DoctorClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id });
        if (doc) {
            const passwordTemp = generarPasswordTemporal();
            doc.password_hash = hashPassword(passwordTemp);
            doc.debe_cambiar_password = true;
            await doc.save();
            const urlLogin = `${obtenerUrlBase(req)}/mi-clinica/login`;
            req.session.ultimaCredencialDoctor = {
                nombre: doc.nombre, sillon: doc.sillon, telefono: doc.telefono_whatsapp,
                usuario: doc.usuario_acceso, passwordTemp,
                mensajeWa: `Hola ${doc.nombre}, tu nueva contraseña temporal para tu agenda en *${req.clinica.nombre}*:\n\n🔐 ${urlLogin}\n👤 Usuario: ${doc.usuario_acceso}\n🔑 Clave temporal: ${passwordTemp}`
            };
        }
    } catch (e) {}
    res.redirect('/mi-clinica/panel?tab=doctores');
});

router.post('/mi-clinica/doctores/:id/eliminar', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const total = await DoctorClinica.countDocuments({ clinica_id: req.clinica._id });
        if (total > 1) await DoctorClinica.findOneAndDelete({ _id: req.params.id, clinica_id: req.clinica._id });
    } catch (e) {}
    res.redirect('/mi-clinica/panel?tab=doctores');
});

router.post('/mi-clinica/pedir-insumos', verificarSesionClinica, async (req, res) => {
    try {
        let cantidades = req.body.cantidades || [];
        let productos = req.body.productos || [];
        if (!Array.isArray(cantidades)) cantidades = [cantidades];
        if (!Array.isArray(productos)) productos = [productos];

        const items = [];
        for (let i = 0; i < productos.length; i++) {
            const prod = String(productos[i] || '').trim();
            const cant = Math.max(1, Number(cantidades[i] || 1));
            if (prod) items.push({ cantidad: cant, producto: prod });
        }

        if (items.length === 0) {
            req.session.alertaPanelClinica = { tipo: 'error', texto: 'Agrega al menos un producto para enviar tu pedido.' };
            return res.redirect('/mi-clinica/panel?tab=insumos');
        }

        const notas = String(req.body.notas_pedido || '').trim();
        if (notas) items.push({ cantidad: 1, producto: `NOTA DE ENTREGA: ${notas}` });

        const solicitante = req.rolClinica === 'doctor'
            ? `${req.doctorActual.nombre} (${req.clinica.nombre})`
            : `${req.clinica.responsable || req.clinica.nombre} (${req.clinica.nombre})`;
        const telefonoSolicitante = (req.rolClinica === 'doctor' && req.doctorActual.telefono_whatsapp)
            ? req.doctorActual.telefono_whatsapp
            : req.clinica.telefono_whatsapp;

        await new Solicitud({
            telefono_cliente: normalizarTelefonoEC(telefonoSolicitante),
            nombre_cliente: solicitante,
            tipo_solicitud: 'pedido',
            contenido_texto: JSON.stringify(items),
            estado_atencion: 'pendiente'
        }).save();

        const resumenLineas = items.map(it => `• ${it.cantidad}x ${it.producto}`).join('\n');
        req.session.ultimoPedidoForestadent = {
            mensajeWa: `🦷 *Nuevo Pedido desde Panel Aliado*\n\n*Solicitante:* ${solicitante}\n*Ciudad:* ${req.clinica.ciudad || 'Ecuador'}\n\n*Detalle:*\n${resumenLineas}`
        };
    } catch (error) {
        console.error('❌ Error registrando pedido a Forestadent:', error);
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo enviar el pedido.' };
    }
    res.redirect('/mi-clinica/panel?tab=insumos');
});

router.post('/mi-clinica/guardar-config', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, manejarSubidaImagen('logo_archivo'), async (req, res) => {
    try {
        const c = req.clinica;
        c.nombre = (req.body.nombre || c.nombre).trim();
        c.responsable = (req.body.responsable || '').trim();
        c.telefono_whatsapp = normalizarTelefonoEC(req.body.telefono_whatsapp || c.telefono_whatsapp);
        c.ciudad = (req.body.ciudad || '').trim();
        c.direccion = (req.body.direccion || '').trim();
        c.horarios = (req.body.horarios || '').trim();
        c.color_primario = (req.body.color_primario || '#0b1f38').trim();
        c.color_acento = (req.body.color_acento || '#cda434').trim();
        c.servicios = (req.body.servicios || '').trim();
        c.mensaje_bienvenida = (req.body.mensaje_bienvenida || '').trim();
        c.instrucciones_ia = (req.body.instrucciones_ia || '').trim();

        // Configuración opcional de WhatsApp Cloud API (si fue habilitado por Super Admin)
        if (c.modulos_erp?.whatsapp_api || req.esModoSoporte) {
            c.whatsapp_api_activo = req.body.whatsapp_api_activo === '1';
            c.whatsapp_api_phone_id = String(req.body.whatsapp_api_phone_id || '').trim();
            const nuevoToken = String(req.body.whatsapp_api_token || '').trim();
            if (nuevoToken) c.whatsapp_api_token = nuevoToken;
        }

        // Clave Gemini propia opcional
        if (req.body.limpiar_gemini_propia === '1') {
            c.gemini_api_key_propia = '';
        } else {
            const nuevaGemini = String(req.body.gemini_api_key_propia || '').trim();
            if (nuevaGemini) c.gemini_api_key_propia = nuevaGemini;
        }

        let mensajeOk = '✅ Configuración guardada. Tu página web, logo e integraciones ya están actualizados.';

        if (req.errorSubida) {
            await c.save();
            req.session.alertaPanelClinica = { tipo: 'error', texto: req.errorSubida };
            return res.redirect('/mi-clinica/panel?tab=config');
        }

        if (req.body.eliminar_logo === '1') {
            if (c.logo_public_id) await eliminarImagenCloudinary(c.logo_public_id);
            c.logo_url = '';
            c.logo_public_id = '';
        } else if (req.file && req.file.buffer) {
            if (cloudinaryEstaConfigurado()) {
                const subido = await subirImagenCloudinary(req.file.buffer, 'forestadent_logos', 600);
                if (c.logo_public_id) await eliminarImagenCloudinary(c.logo_public_id);
                c.logo_url = subido.url;
                c.logo_public_id = subido.public_id;
            } else {
                mensajeOk = '✅ Datos guardados. La subida de logo se activará cuando CLOUDINARY_URL esté configurada en Render.';
            }
        } else if (typeof req.body.logo_url === 'string') {
            const nuevaUrl = req.body.logo_url.trim();
            if (nuevaUrl !== c.logo_url) {
                if (c.logo_public_id) {
                    await eliminarImagenCloudinary(c.logo_public_id);
                    c.logo_public_id = '';
                }
                c.logo_url = nuevaUrl;
            }
        }

        await c.save();
        req.session.alertaPanelClinica = { tipo: 'ok', texto: mensajeOk };
    } catch (error) {
        console.error('❌ Error guardando configuración clínica:', error);
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo guardar la configuración.' };
    }
    res.redirect('/mi-clinica/panel?tab=config');
});

module.exports = router;