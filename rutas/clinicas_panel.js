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

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function normalizarTelefonoEC(tel) {
    let limpio = String(tel || '').replace(/\D/g, '');
    if (limpio.startsWith('09') && limpio.length === 10) limpio = '593' + limpio.substring(1);
    return limpio;
}

function obtenerUrlBase(req) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    return `${proto}://${req.get('host')}`;
}

function obtenerWhatsAppForestadent() {
    const envWa = String(process.env.WHATSAPP_FORESTADENT || '').replace(/\D/g, '');
    return envWa || '593983881967';
}

// ==========================================
// 1. MIDDLEWARES DE SESIÓN, ROL Y SOLO LECTURA
// ==========================================
async function verificarSesionClinica(req, res, next) {
    try {
        if (!req.session || !req.session.clinicaId) {
            return res.redirect('/mi-clinica/login');
        }

        const clinica = await Clinica.findById(req.session.clinicaId);
        const estado = obtenerEstadoCuentaNormalizado(clinica);
        const esSoporte = Boolean(req.session.modoSoporteClinica);

        if (!clinica || (estado === 'bloqueado' && !esSoporte)) {
            delete req.session.clinicaId;
            delete req.session.clinicaRol;
            delete req.session.doctorId;
            delete req.session.modoSoporteClinica;
            return res.redirect('/mi-clinica/login?msg=Cuenta+suspendida+o+no+disponible');
        }

        const rol = req.session.clinicaRol || 'admin';
        req.clinica = clinica;
        req.rolClinica = rol;
        req.estadoCuenta = estado;
        req.esSoloLectura = estado === 'solo_lectura';
        req.esModoSoporte = esSoporte;
        req.doctorActual = null;

        if (rol === 'doctor') {
            const doctor = await DoctorClinica.findOne({ _id: req.session.doctorId, clinica_id: clinica._id });
            if (!doctor || !doctor.activo) {
                delete req.session.clinicaId;
                delete req.session.clinicaRol;
                delete req.session.doctorId;
                return res.redirect('/mi-clinica/login?msg=Tu+usuario+de+doctor+est%C3%A1+pausado');
            }
            req.doctorActual = doctor;

            if (!esSoporte && doctor.debe_cambiar_password && req.path !== '/mi-clinica/cambiar-clave' && req.path !== '/mi-clinica/logout') {
                return res.redirect('/mi-clinica/cambiar-clave');
            }
        } else if (!esSoporte && clinica.debe_cambiar_password && req.path !== '/mi-clinica/cambiar-clave' && req.path !== '/mi-clinica/logout' && req.path !== '/mi-clinica/salir-soporte') {
            return res.redirect('/mi-clinica/cambiar-clave');
        }

        next();
    } catch (error) {
        console.error('❌ Error middleware /mi-clinica:', error);
        res.redirect('/mi-clinica/login');
    }
}

function soloAdminClinica(req, res, next) {
    if (req.rolClinica !== 'admin') {
        return res.redirect('/mi-clinica/panel?tab=agenda&err=Acceso+solo+para+administrador+de+la+cl%C3%ADnica');
    }
    next();
}

function requerirCuentaActiva(req, res, next) {
    if (req.esSoloLectura && !req.esModoSoporte) {
        req.session.alertaPanelClinica = {
            tipo: 'error',
            texto: '🟡 Tu cuenta está en Modo Solo Lectura: puedes consultar y exportar tus registros, pero las nuevas citas y cambios están pausados hasta reactivar tus compras con Forestadent Ecuador.'
        };
        return res.redirect(req.get('referer') || '/mi-clinica/panel');
    }
    next();
}

// ==========================================
// 2. LOGIN UNIFICADO, LOGOUT Y SALIDA DE SOPORTE
// ==========================================
router.get('/mi-clinica/login', (req, res) => {
    if (req.session && req.session.clinicaId) return res.redirect('/mi-clinica/panel');

    const mensajeError = req.query.msg
        ? `<div class="bg-red-50 border border-red-200 text-red-700 text-xs font-bold p-3.5 rounded-xl mb-5 flex items-center gap-2"><span>⚠️</span><span>${esc(req.query.msg)}</span></div>`
        : '';

    res.send(`<!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Acceso Clientes Aliados | Panel ERP Forestadent</title>
        <script src="https://cdn.tailwindcss.com"></script>
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
        <style>body { font-family: 'Inter', sans-serif; }</style>
    </head>
    <body class="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 flex items-center justify-center p-4">
        <div class="w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden border border-white/10">
            <div class="bg-[#0B1120] px-8 pt-8 pb-7 text-center border-b-4 border-[#C5A059]">
                <div class="bg-white rounded-2xl h-16 w-56 mx-auto flex items-center justify-center overflow-hidden shadow-md mb-4 px-2">
                    <img src="/logo-vector-forestadent.webp" alt="Forestadent Ecuador" class="w-full h-full object-contain scale-[1.3]" onerror="this.style.display='none'">
                </div>
                <h1 class="text-lg font-extrabold uppercase text-white tracking-wider">Mi Consultorio IA</h1>
                <p class="text-[11px] text-[#C5A059] font-bold mt-1 tracking-widest uppercase">Acceso Administradores y Doctores</p>
            </div>
            <div class="p-8">
                ${mensajeError}
                <form action="/mi-clinica/login" method="POST" class="space-y-4">
                    <div>
                        <label class="block text-[11px] font-extrabold text-slate-600 uppercase mb-1.5 tracking-wider">Usuario (Clínica o Doctor)</label>
                        <input type="text" name="usuario" required autocomplete="username" placeholder="Ej: dra.perez" class="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm font-medium outline-none focus:ring-2 focus:ring-[#C5A059] focus:border-[#C5A059]">
                    </div>
                    <div>
                        <label class="block text-[11px] font-extrabold text-slate-600 uppercase mb-1.5 tracking-wider">Contraseña</label>
                        <input type="password" name="password" required autocomplete="current-password" placeholder="••••••••" class="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm font-medium outline-none focus:ring-2 focus:ring-[#C5A059] focus:border-[#C5A059]">
                    </div>
                    <button type="submit" class="w-full bg-[#0B1120] hover:bg-slate-800 text-white font-extrabold py-3.5 rounded-xl mt-2 uppercase tracking-widest text-xs shadow-lg transition">
                        Ingresar a mi Panel →
                    </button>
                </form>
                <p class="text-[11px] text-slate-400 text-center mt-6">Ecosistema Clínico e IA para aliados de Forestadent Ecuador</p>
            </div>
        </div>
    </body>
    </html>`);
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
// 3. CAMBIO DE CONTRASEÑA
// ==========================================
router.get('/mi-clinica/cambiar-clave', verificarSesionClinica, (req, res) => {
    const err = req.query.err
        ? `<div class="bg-red-50 border border-red-200 text-red-700 text-xs font-bold p-3 rounded-xl mb-4">${esc(req.query.err)}</div>`
        : '';
    const esDoctor = req.rolClinica === 'doctor';
    const nombreMostrar = esDoctor ? req.doctorActual.nombre : (req.clinica.responsable || req.clinica.nombre);
    const esObligatorio = esDoctor ? req.doctorActual.debe_cambiar_password : req.clinica.debe_cambiar_password;

    res.send(`<!DOCTYPE html>
    <html lang="es">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Actualizar Contraseña | ${esc(req.clinica.nombre)}</title>
        <script src="https://cdn.tailwindcss.com"></script>
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
        <style>body { font-family: 'Inter', sans-serif; }</style>
    </head>
    <body class="bg-slate-900 min-h-screen flex items-center justify-center p-4">
        <div class="bg-white rounded-3xl shadow-2xl w-full max-w-md p-8 border-t-8 border-[#C5A059]">
            <h1 class="text-xl font-extrabold text-[#0B1120] mb-1">
                ${esObligatorio ? '🔐 Configura tu Contraseña Definitiva' : '🔐 Cambiar Contraseña'}
            </h1>
            <p class="text-xs text-slate-500 mb-5">
                Hola <strong>${esc(nombreMostrar)}</strong>.
                ${esObligatorio ? 'Por seguridad, reemplaza tu clave temporal antes de ingresar al panel.' : 'Ingresa tu nueva contraseña personal.'}
            </p>
            ${err}
            <form action="/mi-clinica/cambiar-clave" method="POST" class="space-y-4">
                <div>
                    <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nueva contraseña (mínimo 6 caracteres)</label>
                    <input type="password" name="nueva_password" required minlength="6" class="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm outline-none focus:border-[#0B1120]">
                </div>
                <div>
                    <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Confirmar nueva contraseña</label>
                    <input type="password" name="confirmar_password" required minlength="6" class="w-full border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm outline-none focus:border-[#0B1120]">
                </div>
                <button type="submit" class="w-full bg-[#0B1120] hover:bg-slate-800 text-white font-extrabold py-3 rounded-xl shadow transition text-xs uppercase tracking-wider">
                    Guardar Contraseña y Continuar
                </button>
                ${!esObligatorio ? '<a href="/mi-clinica/panel" class="block text-center text-xs text-slate-500 hover:underline mt-2">Volver al panel</a>' : ''}
            </form>
        </div>
    </body>
    </html>`);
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
// 4. KIT QR PNG Y EXPORTAR CSV (DISPONIBLE INCLUSO EN SOLO LECTURA)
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
// 5. PANEL PRIVADO PRINCIPAL MULTI-ROL (/mi-clinica/panel)
// ==========================================
router.get('/mi-clinica/panel', verificarSesionClinica, async (req, res) => {
    try {
        const c = req.clinica;
        const esAdmin = req.rolClinica === 'admin';
        const doctores = await asegurarDoctorPrincipal(c);
        const mapaDoctores = new Map(doctores.map(d => [String(d._id), d]));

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

        const urlPublica = `${obtenerUrlBase(req)}/c/${c.slug}`;
        const urlLogin = `${obtenerUrlBase(req)}/mi-clinica/login`;
        const alertaFlash = req.session.alertaPanelClinica || null;
        delete req.session.alertaPanelClinica;
        const credencialDoctor = req.session.ultimaCredencialDoctor || null;
        delete req.session.ultimaCredencialDoctor;
        const pedidoEnviado = req.session.ultimoPedidoForestadent || null;
        delete req.session.ultimoPedidoForestadent;

        const bannerSoporte = req.esModoSoporte ? `
            <div class="mb-5 px-5 py-3 rounded-2xl bg-indigo-950 text-white border border-indigo-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-md">
                <div class="text-xs font-bold">🛠️ Modo Soporte Forestadent — Estás viendo el panel de <span class="text-[#C5A059]">${esc(c.nombre)}</span> (${esc(req.estadoCuenta)}).</div>
                <a href="/mi-clinica/salir-soporte" class="bg-[#C5A059] hover:bg-amber-500 text-[#0B1120] text-xs font-extrabold px-4 py-1.5 rounded-xl transition whitespace-nowrap">← Volver a Torre de Control</a>
            </div>` : '';

        const bannerSoloLectura = req.esSoloLectura ? `
            <div class="mb-5 px-5 py-4 rounded-2xl bg-amber-50 border-2 border-amber-400 text-amber-950 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-xs">
                <div class="text-xs">
                    <p class="font-extrabold text-sm">🟡 Cuenta en Modo Solo Lectura</p>
                    <p class="mt-0.5 text-amber-900">Conservas acceso total para consultar y exportar tus registros de pacientes. Tu Asistente IA y el agendamiento en línea se reactivarán automáticamente al registrar tus próximas compras de insumos.</p>
                </div>
                <a href="/mi-clinica/panel?tab=insumos" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] text-xs font-extrabold px-4 py-2.5 rounded-xl whitespace-nowrap transition">📦 Pedir a Forestadent</a>
            </div>` : '';

        const bannerAnuncioGlobal = (cfgGlobal?.anuncio_activo && (cfgGlobal.anuncio_titulo || cfgGlobal.anuncio_texto)) ? `
            <div class="mb-5 px-5 py-3.5 rounded-2xl bg-gradient-to-r from-[#0B1120] to-slate-800 text-white border-l-4 border-[#C5A059] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
                <div class="text-xs">
                    <span class="text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059]">📢 Aviso Forestadent Ecuador</span>
                    ${cfgGlobal.anuncio_titulo ? `<p class="font-extrabold text-sm mt-0.5">${esc(cfgGlobal.anuncio_titulo)}</p>` : ''}
                    ${cfgGlobal.anuncio_texto ? `<p class="text-slate-300 mt-0.5">${esc(cfgGlobal.anuncio_texto)}</p>` : ''}
                </div>
                ${cfgGlobal.anuncio_url ? `<a href="${esc(cfgGlobal.anuncio_url)}" target="_blank" class="bg-[#C5A059] hover:bg-amber-500 text-[#0B1120] text-xs font-extrabold px-4 py-2 rounded-xl whitespace-nowrap transition">Ver detalle ↗</a>` : ''}
            </div>` : '';

        let avisoSuperior = '';
        if (alertaFlash) {
            avisoSuperior = `<div class="mb-5 px-5 py-3.5 rounded-2xl border text-xs font-bold ${alertaFlash.tipo === 'error' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}">${esc(alertaFlash.texto)}</div>`;
        } else if (req.query.ok === 'clave') {
            avisoSuperior = `<div class="mb-5 px-5 py-3.5 rounded-2xl border bg-emerald-50 border-emerald-200 text-emerald-900 text-xs font-bold">✅ Contraseña actualizada correctamente. ¡Bienvenido a tu panel!</div>`;
        } else if (req.query.err) {
            avisoSuperior = `<div class="mb-5 px-5 py-3.5 rounded-2xl border bg-red-50 border-red-200 text-red-800 text-xs font-bold">⚠️ ${esc(req.query.err)}</div>`;
        }

        const nombreUsuarioActivo = esAdmin ? (c.responsable || c.nombre) : req.doctorActual.nombre;
        const etiquetaRol = esAdmin ? 'Admin de Clínica' : `${req.doctorActual.sillon || 'Doctor'}`;

        let contenidoTab = '';

        // --- TAB AGENDA ---
        if (tabActual === 'agenda') {
            const opcionesDocFiltro = esAdmin ? `
                <select name="doc" onchange="this.form.submit()" class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold bg-white">
                    <option value="todos" ${filtroDocAgenda === 'todos' ? 'selected' : ''}>🦷 Todos los Sillones (${doctores.length})</option>
                    ${doctores.map(d => `<option value="${d._id}" ${String(d._id) === filtroDocAgenda ? 'selected' : ''}>${esc(d.nombre)} (${esc(d.sillon)})</option>`).join('')}
                </select>` : '';

            const opcionesDocManual = (esAdmin ? doctores.filter(d => d.activo) : [req.doctorActual]).map(d =>
                `<option value="${d._id}">${esc(d.nombre)} — ${esc(d.sillon)}</option>`
            ).join('');

            const filasCitas = citas.length > 0 ? citas.map(ci => {
                const doc = mapaDoctores.get(String(ci.doctor_id));
                const nombreDoc = doc ? `${doc.nombre} (${doc.sillon})` : 'Especialista';
                const fechaBonita = formatearFechaBonita(ci.fecha);

                let badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 uppercase">⏳ Pendiente Conf.</span>';
                if (ci.estado === 'confirmada') badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase">✅ Confirmada</span>';
                else if (ci.estado === 'atendida') badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200 uppercase">🏁 Atendida</span>';
                else if (ci.estado === 'cancelada') badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200 uppercase line-through">Cancelada</span>';

                const telLimpio = normalizarTelefonoEC(ci.paciente_telefono);
                const msgWaConf = `Hola ${ci.paciente_nombre}, te confirmamos tu cita en *${c.nombre}* con *${doc ? doc.nombre : c.nombre}* el día *${fechaBonita}* a las *${ci.hora_inicio}*${c.direccion ? ` (${c.direccion})` : ''}. ¡Te esperamos!`;
                const linkWa = telLimpio ? `https://wa.me/${telLimpio}?text=${encodeURIComponent(msgWaConf)}` : '';

                return `
                <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition">
                    <td class="px-4 py-3.5 whitespace-nowrap">
                        <div class="font-extrabold text-xs text-slate-900">${esc(fechaBonita)}</div>
                        <div class="text-xs font-mono font-bold text-sky-700">${esc(ci.hora_inicio)} – ${esc(ci.hora_fin)}</div>
                    </td>
                    <td class="px-4 py-3.5">
                        <div class="font-bold text-xs text-slate-900">${esc(ci.paciente_nombre)}</div>
                        <div class="text-[11px] font-mono text-slate-500">${esc(ci.paciente_telefono)}</div>
                        <div class="text-[11px] text-slate-500 mt-0.5 truncate max-w-xs">${esc(ci.motivo)}</div>
                    </td>
                    <td class="px-4 py-3.5 text-xs font-semibold text-slate-700 whitespace-nowrap">${esc(nombreDoc)}</td>
                    <td class="px-4 py-3.5 text-center whitespace-nowrap">${badge}</td>
                    <td class="px-4 py-3.5">
                        <div class="flex flex-wrap gap-1.5 justify-end">
                            ${ci.estado === 'pendiente_confirmacion' ? `<form action="/mi-clinica/cita/${ci._id}/estado" method="POST"><input type="hidden" name="estado" value="confirmada"><button type="submit" class="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition">✅ Confirmar</button></form>` : ''}
                            ${ci.estado === 'confirmada' ? `<form action="/mi-clinica/cita/${ci._id}/estado" method="POST"><input type="hidden" name="estado" value="atendida"><button type="submit" class="bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition">🏁 Atendida</button></form>` : ''}
                            ${ci.estado !== 'cancelada' && ci.estado !== 'atendida' ? `<form action="/mi-clinica/cita/${ci._id}/estado" method="POST" onsubmit="return confirm('¿Cancelar esta cita y liberar el horario en la agenda?');"><input type="hidden" name="estado" value="cancelada"><button type="submit" class="bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition">✕ Liberar</button></form>` : ''}
                            ${linkWa ? `<a href="${linkWa}" target="_blank" class="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition">📲 WA</a>` : ''}
                        </div>
                    </td>
                </tr>`;
            }).join('') : `<tr><td colspan="5" class="p-10 text-center text-xs text-slate-400">No hay citas en este filtro. Las citas agendadas por la IA aparecerán aquí bloqueando el cupo automáticamente.</td></tr>`;

            contenidoTab = `
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Agenda Inteligente (Hora Ecuador)</span>
                        <h1 class="text-2xl font-extrabold text-slate-900">Control de Citas ${esAdmin ? 'Multi-Sillón' : '— ' + esc(req.doctorActual.nombre)}</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Hoy: <strong>${esc(formatearFechaBonita(ahoraEC.fechaStr))}</strong> · Las citas agendadas por IA quedan bloqueadas como <em>Pendiente de confirmación</em>.</p>
                    </div>
                    <form method="GET" action="/mi-clinica/panel" class="flex flex-wrap gap-2">
                        <input type="hidden" name="tab" value="agenda">
                        <select name="rango" onchange="this.form.submit()" class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold bg-white">
                            <option value="proximos" ${filtroRango === 'proximos' ? 'selected' : ''}>📅 Próximas citas</option>
                            <option value="hoy" ${filtroRango === 'hoy' ? 'selected' : ''}>📌 Solo hoy</option>
                            <option value="pendientes" ${filtroRango === 'pendientes' ? 'selected' : ''}>⏳ Pendientes por confirmar (${totalPendientesConf})</option>
                            <option value="todos" ${filtroRango === 'todos' ? 'selected' : ''}>🗂️ Historial completo</option>
                        </select>
                        ${opcionesDocFiltro}
                    </form>
                </div>

                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 mb-6">
                    <h2 class="text-xs font-extrabold text-slate-800 uppercase tracking-wider mb-3">➕ Agendar Cita Manual (Bloquea automáticamente en la IA)</h2>
                    <form action="/mi-clinica/cita/crear" method="POST" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                        <select name="doctor_id" required class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold bg-white">${opcionesDocManual}</select>
                        <input type="text" name="paciente_nombre" required placeholder="Nombre del paciente *" class="border border-slate-300 rounded-xl px-3 py-2 text-xs">
                        <input type="text" name="paciente_telefono" required placeholder="WhatsApp (099...) *" class="border border-slate-300 rounded-xl px-3 py-2 text-xs">
                        <input type="date" name="fecha" required value="${ahoraEC.fechaStr}" min="${ahoraEC.fechaStr}" class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold">
                        <input type="time" name="hora_inicio" required value="09:00" class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold">
                        <button type="submit" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase rounded-xl px-4 py-2 transition">Agendar</button>
                        <input type="text" name="motivo" placeholder="Motivo / tratamiento (Ej: Control brackets, valoración inicial...)" class="sm:col-span-2 lg:col-span-6 border border-slate-200 bg-slate-50 rounded-xl px-3 py-2 text-xs">
                    </form>
                </div>

                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold text-slate-400 uppercase tracking-wider">
                                    <th class="px-4 py-3">Fecha y Hora</th>
                                    <th class="px-4 py-3">Paciente y Motivo</th>
                                    <th class="px-4 py-3">Doctor / Sillón</th>
                                    <th class="px-4 py-3 text-center">Estado</th>
                                    <th class="px-4 py-3 text-right">Acciones</th>
                                </tr>
                            </thead>
                            <tbody>${filasCitas}</tbody>
                        </table>
                    </div>
                </div>`;
        }

        // --- TAB PACIENTES ---
        if (tabActual === 'pacientes') {
            const filasPac = pacientes.length > 0 ? pacientes.map((p, idx) => {
                const fechaTxt = p.ultima_interaccion || p.fecha
                    ? new Date(p.ultima_interaccion || p.fecha).toLocaleDateString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
                    : '';
                const telLimpio = normalizarTelefonoEC(p.telefono);
                const linkWa = `https://wa.me/${telLimpio}?text=${encodeURIComponent(`Hola ${p.nombre}, te escribimos desde ${c.nombre} en seguimiento a tu consulta.`)}`;
                const cantMsgs = Array.isArray(p.mensajes) ? p.mensajes.length : 0;
                const badgeCanal = p.canal === 'whatsapp_api'
                    ? '<span class="text-[10px] font-bold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-md">WhatsApp API</span>'
                    : p.canal === 'manual'
                        ? '<span class="text-[10px] font-bold bg-slate-100 text-slate-600 px-2 py-0.5 rounded-md">Manual</span>'
                        : '<span class="text-[10px] font-bold bg-sky-50 text-sky-700 px-2 py-0.5 rounded-md">Web IA</span>';

                return `
                <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition fila-pac" data-q="${esc(((p.numero_paciente || '') + ' ' + p.nombre + ' ' + (p.cedula || '') + ' ' + p.telefono + ' ' + (p.motivo || '')).toLowerCase())}">
                    <td class="px-4 py-3.5">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            ${p.numero_paciente ? `<span class="text-[10px] font-mono font-extrabold bg-[#0B1120] text-[#C5A059] px-1.5 py-0.5 rounded">#${p.numero_paciente}</span>` : ''}
                            <span class="font-bold text-xs text-slate-900">${esc(p.nombre)}</span>
                        </div>
                        <div class="text-[11px] font-mono text-slate-500 mt-0.5">${esc(p.telefono)}${p.cedula ? ` · CI: ${esc(p.cedula)}` : ''} · ${esc(fechaTxt)}</div>
                        <div class="mt-1">${badgeCanal}</div>
                    </td>
                    <td class="px-4 py-3.5 text-xs text-slate-700 max-w-xs">
                        <p class="font-medium line-clamp-2">${esc(p.motivo || 'Consulta general')}</p>
                        ${p.notas ? `<p class="text-[11px] text-amber-800 bg-amber-50 px-2 py-0.5 rounded mt-1 inline-block">📝 ${esc(p.notas)}</p>` : ''}
                    </td>
                    <td class="px-4 py-3.5">
                        <form action="/mi-clinica/paciente/${p._id}/actualizar" method="POST" class="flex flex-col gap-1.5 min-w-[165px]">
                            <select name="estado" onchange="this.form.submit()" class="text-xs font-bold border border-slate-300 rounded-lg px-2 py-1.5 bg-white">
                                <option value="nuevo" ${p.estado === 'nuevo' ? 'selected' : ''}>🟡 Nuevo</option>
                                <option value="contactado" ${p.estado === 'contactado' ? 'selected' : ''}>🔵 Contactado</option>
                                <option value="agendado" ${p.estado === 'agendado' ? 'selected' : ''}>🟢 Agendado</option>
                                <option value="en_tratamiento" ${p.estado === 'en_tratamiento' ? 'selected' : ''}>🦷 En Tratamiento</option>
                                <option value="finalizado" ${p.estado === 'finalizado' ? 'selected' : ''}>🏁 Finalizado</option>
                                <option value="descartado" ${p.estado === 'descartado' ? 'selected' : ''}>⚪ Cerrado</option>
                            </select>
                            <div class="flex gap-1">
                                <input type="text" name="notas" value="${esc(p.notas || '')}" placeholder="Agregar nota..." class="flex-1 text-[11px] border border-slate-200 rounded-lg px-2 py-1">
                                <button type="submit" class="bg-slate-800 text-white text-[10px] font-bold px-2 rounded-lg">💾</button>
                            </div>
                        </form>
                    </td>
                    <td class="px-4 py-3.5 text-right whitespace-nowrap">
                        <div class="flex justify-end gap-1.5">
                            <a href="/mi-clinica/paciente/${p._id}/expediente" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] text-[11px] font-extrabold px-3 py-1.5 rounded-lg transition">📋 Expediente</a>
                            <button type="button" onclick="verHistorialChat(${idx})" class="bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 text-[11px] font-bold px-3 py-1.5 rounded-lg transition">💬 Chat (${cantMsgs})</button>
                            <a href="${linkWa}" target="_blank" class="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg transition">WhatsApp</a>
                        </div>
                    </td>
                </tr>`;
            }).join('') : `<tr><td colspan="4" class="p-10 text-center text-xs text-slate-400">Aún no hay pacientes registrados. Comparte tu enlace público o código QR para captar leads 24/7.</td></tr>`;

            const chatsDataJson = JSON.stringify(pacientes.map(p => ({
                nombre: p.nombre,
                telefono: p.telefono,
                mensajes: Array.isArray(p.mensajes) ? p.mensajes : [],
                resumen: p.resumen_ia || ''
            }))).replace(/</g, '\\u003c');

            contenidoTab = `
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Mini-CRM Clínico</span>
                        <h1 class="text-2xl font-extrabold text-slate-900">Base de Pacientes e Historial IA (${pacientes.length})</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Abre el expediente clínico de cualquier paciente para evoluciones, odontograma, fotos y PDFs firmados.</p>
                    </div>
                    <a href="/mi-clinica/pacientes/exportar-csv" class="bg-[#0B1120] hover:bg-slate-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs transition">⬇️ Exportar Base (.CSV)</a>
                </div>

                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 mb-6">
                    <h2 class="text-xs font-extrabold text-slate-800 uppercase tracking-wider mb-3">➕ Registrar Paciente Manualmente</h2>
                    <form action="/mi-clinica/paciente/crear" method="POST" class="grid grid-cols-1 md:grid-cols-5 gap-3">
                        <input type="text" name="nombre" required placeholder="Nombre completo *" class="border border-slate-300 rounded-xl px-3 py-2 text-xs">
                        <input type="text" name="telefono" required placeholder="WhatsApp (099...) *" class="border border-slate-300 rounded-xl px-3 py-2 text-xs">
                        <input type="text" name="cedula" placeholder="Cédula / Pasaporte (opc.)" class="border border-slate-300 rounded-xl px-3 py-2 text-xs">
                        <input type="text" name="motivo" placeholder="Tratamiento / interés" class="border border-slate-300 rounded-xl px-3 py-2 text-xs">
                        <button type="submit" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase rounded-xl px-4 py-2 transition">Guardar Paciente</button>
                    </form>
                </div>

                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                    <div class="p-4 border-b border-slate-100 bg-slate-50/70">
                        <input type="text" id="buscarPac" onkeyup="filtrarPacientes()" placeholder="🔍 Buscar por N° ficha, nombre, cédula o teléfono..." class="w-full md:w-96 border border-slate-300 bg-white rounded-xl px-3.5 py-2 text-xs outline-none focus:border-[#C5A059]">
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold text-slate-400 uppercase">
                                    <th class="px-4 py-3">Paciente / N° Ficha</th>
                                    <th class="px-4 py-3">Consulta / Notas</th>
                                    <th class="px-4 py-3">Seguimiento</th>
                                    <th class="px-4 py-3 text-right">Expediente y Chat</th>
                                </tr>
                            </thead>
                            <tbody>${filasPac}</tbody>
                        </table>
                    </div>
                </div>

                <div id="modalChatPac" class="fixed inset-0 bg-slate-950/60 z-50 hidden flex items-center justify-center p-4">
                    <div class="bg-white rounded-2xl shadow-2xl w-full max-w-xl overflow-hidden border border-slate-200">
                        <div class="bg-[#0B1120] text-white px-5 py-4 flex justify-between items-center border-b-4 border-[#C5A059]">
                            <div>
                                <h3 id="chatPacTitulo" class="text-sm font-extrabold">Historial de Conversación</h3>
                                <p id="chatPacSub" class="text-[11px] text-slate-300 font-mono"></p>
                            </div>
                            <button type="button" onclick="document.getElementById('modalChatPac').classList.add('hidden')" class="text-slate-400 hover:text-white text-2xl leading-none">&times;</button>
                        </div>
                        <div id="chatPacCuerpo" class="p-5 max-h-[65vh] overflow-y-auto bg-slate-50 space-y-3 text-xs"></div>
                    </div>
                </div>

                <script>
                    const CHATS_PAC = ${chatsDataJson};
                    function filtrarPacientes() {
                        const q = (document.getElementById('buscarPac').value || '').toLowerCase();
                        document.querySelectorAll('.fila-pac').forEach(tr => {
                            tr.style.display = !q || (tr.dataset.q || '').includes(q) ? '' : 'none';
                        });
                    }
                    function verHistorialChat(idx) {
                        const p = CHATS_PAC[idx];
                        if (!p) return;
                        document.getElementById('chatPacTitulo').textContent = '💬 Chat con ' + p.nombre;
                        document.getElementById('chatPacSub').textContent = p.telefono;
                        const cuerpo = document.getElementById('chatPacCuerpo');
                        if (p.mensajes && p.mensajes.length > 0) {
                            cuerpo.innerHTML = p.mensajes.map(m => {
                                const esUsr = m.rol === 'usuario';
                                const div = document.createElement('div');
                                div.textContent = m.texto;
                                const txtSeguro = div.innerHTML.replace(/\\n/g, '<br>');
                                return '<div class="flex ' + (esUsr ? 'justify-end' : 'justify-start') + '">' +
                                    '<div class="max-w-[85%] px-3.5 py-2.5 rounded-2xl shadow-xs ' + (esUsr ? 'bg-[#0B1120] text-white' : 'bg-white border border-slate-200 text-slate-800') + '">' +
                                    '<p class="text-[10px] font-bold opacity-70 mb-0.5">' + (esUsr ? 'Paciente' : 'Asistente IA') + '</p>' +
                                    '<p>' + txtSeguro + '</p></div></div>';
                            }).join('');
                        } else {
                            cuerpo.innerHTML = '<div class="text-center text-slate-500 py-8">' + (p.resumen ? '<p class="font-bold mb-1">Resumen guardado:</p><p>' + p.resumen + '</p>' : 'Este paciente aún no registra mensajes en el historial.') + '</div>';
                        }
                        document.getElementById('modalChatPac').classList.remove('hidden');
                    }
                </script>`;
        }

        // --- TAB HORARIO ---
        if (tabActual === 'horario') {
            const diasNombres = [
                { num: 1, nom: 'Lunes' }, { num: 2, nom: 'Martes' }, { num: 3, nom: 'Miércoles' },
                { num: 4, nom: 'Jueves' }, { num: 5, nom: 'Viernes' }, { num: 6, nom: 'Sábado' }, { num: 0, nom: 'Domingo' }
            ];
            const diasActivos = Array.isArray(docHorario.dias_laborales) ? docHorario.dias_laborales.map(Number) : [1, 2, 3, 4, 5];

            const selectorDoctorHorario = esAdmin && doctores.length > 1 ? `
                <form method="GET" action="/mi-clinica/panel" class="mb-5 flex items-center gap-2">
                    <input type="hidden" name="tab" value="horario">
                    <label class="text-xs font-bold text-slate-600">Configurando agenda de:</label>
                    <select name="doc_horario" onchange="this.form.submit()" class="border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold bg-white">
                        ${doctores.map(d => `<option value="${d._id}" ${String(d._id) === String(docHorario._id) ? 'selected' : ''}>${esc(d.nombre)} (${esc(d.sillon)})</option>`).join('')}
                    </select>
                </form>` : '';

            const filasBloqueos = bloqueosDoc.length > 0 ? bloqueosDoc.map(b => `
                <div class="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
                    <div>
                        <p class="font-extrabold text-slate-900">${esc(formatearFechaBonita(b.fecha))} ${b.todo_el_dia ? '· Todo el día' : `· ${esc(b.hora_inicio)} a ${esc(b.hora_fin)}`}</p>
                        <p class="text-[11px] text-slate-500">${esc(b.motivo)}</p>
                    </div>
                    <form action="/mi-clinica/bloqueo/${b._id}/eliminar" method="POST">
                        <input type="hidden" name="doc_horario" value="${docHorario._id}">
                        <button type="submit" class="text-red-600 hover:text-red-800 font-bold text-xs px-2.5 py-1 rounded-lg bg-red-50 border border-red-200">🗑 Quitar</button>
                    </form>
                </div>
            `).join('') : '<p class="text-xs text-slate-400">No tienes bloqueos futuros registrados.</p>';

            contenidoTab = `
                <div class="mb-6">
                    <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Disponibilidad Real</span>
                    <h1 class="text-2xl font-extrabold text-slate-900">Mi Horario y Bloqueos de Agenda</h1>
                    <p class="text-xs text-slate-500 mt-0.5">El Asistente IA solo ofrecerá cupos libres dentro de esta jornada (hora de Ecuador UTC-5).</p>
                </div>
                ${selectorDoctorHorario}
                <div class="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    <form action="/mi-clinica/horario/guardar" method="POST" class="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
                        <input type="hidden" name="doctor_id" value="${docHorario._id}">
                        <h2 class="text-sm font-extrabold text-slate-900 border-b border-slate-100 pb-3">🕒 Jornada de ${esc(docHorario.nombre)} (${esc(docHorario.sillon)})</h2>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-2">Días de Atención</label>
                            <div class="flex flex-wrap gap-2">
                                ${diasNombres.map(d => `<label class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold cursor-pointer"><input type="checkbox" name="dias_laborales" value="${d.num}" ${diasActivos.includes(d.num) ? 'checked' : ''} class="accent-[#0B1120]"><span>${d.nom}</span></label>`).join('')}
                            </div>
                        </div>
                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Apertura</label><input type="time" name="hora_inicio" value="${esc(docHorario.hora_inicio || '09:00')}" class="w-full border border-slate-300 rounded-xl p-2 text-xs font-bold"></div>
                            <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Cierre</label><input type="time" name="hora_fin" value="${esc(docHorario.hora_fin || '18:00')}" class="w-full border border-slate-300 rounded-xl p-2 text-xs font-bold"></div>
                            <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Almuerzo Ini.</label><input type="time" name="almuerzo_inicio" value="${esc(docHorario.almuerzo_inicio || '13:00')}" class="w-full border border-slate-300 rounded-xl p-2 text-xs font-bold"></div>
                            <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Almuerzo Fin</label><input type="time" name="almuerzo_fin" value="${esc(docHorario.almuerzo_fin || '14:00')}" class="w-full border border-slate-300 rounded-xl p-2 text-xs font-bold"></div>
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Duración estándar de cada cita</label>
                            <select name="duracion_cita_min" class="w-full sm:w-56 border border-slate-300 rounded-xl p-2.5 text-xs font-bold bg-white">
                                ${[20, 30, 45, 60, 90].map(m => `<option value="${m}" ${Number(docHorario.duracion_cita_min || 45) === m ? 'selected' : ''}>${m} minutos</option>`).join('')}
                            </select>
                        </div>
                        <div class="pt-2 text-right">
                            <button type="submit" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase px-6 py-3 rounded-xl shadow-xs transition">💾 Guardar Jornada</button>
                        </div>
                    </form>

                    <div class="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
                        <h2 class="text-sm font-extrabold text-slate-900 border-b border-slate-100 pb-3">🚫 Bloquear Día o Franja</h2>
                        <form action="/mi-clinica/bloqueo/crear" method="POST" class="space-y-3">
                            <input type="hidden" name="doctor_id" value="${docHorario._id}">
                            <div>
                                <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Fecha a bloquear *</label>
                                <input type="date" name="fecha" required min="${ahoraEC.fechaStr}" value="${ahoraEC.fechaStr}" class="w-full border border-slate-300 rounded-xl p-2 text-xs font-bold">
                            </div>
                            <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                                <input type="checkbox" name="todo_el_dia" value="1" checked onchange="document.getElementById('horasBloq').classList.toggle('hidden', this.checked)">
                                <span>Bloquear todo el día</span>
                            </label>
                            <div id="horasBloq" class="hidden grid grid-cols-2 gap-2">
                                <input type="time" name="hora_inicio" value="09:00" class="border border-slate-300 rounded-xl p-2 text-xs font-bold">
                                <input type="time" name="hora_fin" value="13:00" class="border border-slate-300 rounded-xl p-2 text-xs font-bold">
                            </div>
                            <input type="text" name="motivo" placeholder="Motivo (Ej: Congreso de Ortodoncia)" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs">
                            <button type="submit" class="w-full bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs uppercase py-2.5 rounded-xl transition">Bloquear en Agenda</button>
                        </form>
                        <div class="pt-3 border-t border-slate-100 space-y-2">${filasBloqueos}</div>
                    </div>
                </div>`;
        }

        // --- TAB DOCTORES / SILLONES ---
        if (tabActual === 'doctores' && esAdmin) {
            const bloqueCredDoc = credencialDoctor ? `
                <div class="bg-emerald-50 border-2 border-emerald-400 rounded-2xl p-5 mb-6 shadow-sm">
                    <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-3">
                        <h3 class="text-sm font-extrabold text-emerald-950">✅ Mini-Panel creado para ${esc(credencialDoctor.nombre)} (${esc(credencialDoctor.sillon)})</h3>
                        <div class="flex gap-2">
                            ${credencialDoctor.telefono ? `<a href="https://wa.me/${esc(credencialDoctor.telefono)}?text=${encodeURIComponent(credencialDoctor.mensajeWa)}" target="_blank" class="bg-emerald-600 text-white text-xs font-bold px-3.5 py-2 rounded-xl">📲 Enviar por WhatsApp</a>` : ''}
                            <button type="button" onclick="navigator.clipboard.writeText(document.getElementById('credDocCopy').value).then(()=>alert('✅ Copiado'))" class="bg-[#0B1120] text-white text-xs font-bold px-3.5 py-2 rounded-xl">📋 Copiar</button>
                        </div>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white p-3.5 rounded-xl border border-emerald-200 text-xs">
                        <div><span class="text-[10px] font-bold text-slate-400 uppercase block">Enlace Login</span><span class="font-semibold text-sky-700 break-all">${esc(urlLogin)}</span></div>
                        <div><span class="text-[10px] font-bold text-slate-400 uppercase block">Usuario Doctor</span><span class="font-mono font-extrabold text-slate-900">${esc(credencialDoctor.usuario)}</span></div>
                        <div><span class="text-[10px] font-bold text-slate-400 uppercase block">Clave Temporal</span><span class="font-mono font-extrabold text-emerald-700">${esc(credencialDoctor.passwordTemp)}</span></div>
                    </div>
                    <textarea id="credDocCopy" class="hidden">${esc(credencialDoctor.mensajeWa)}</textarea>
                </div>` : '';

            const filasDocs = doctores.map(d => `
                <tr class="border-b border-slate-100 hover:bg-slate-50">
                    <td class="px-4 py-3.5">
                        <div class="font-bold text-xs text-slate-900">${esc(d.nombre)} ${d.es_principal ? '<span class="text-[10px] bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full ml-1">Principal</span>' : ''}</div>
                        <div class="text-[11px] text-slate-500">${esc(d.especialidad)} · <strong>${esc(d.sillon)}</strong></div>
                    </td>
                    <td class="px-4 py-3.5 text-xs font-mono text-slate-700">${esc(d.usuario_acceso)}</td>
                    <td class="px-4 py-3.5 text-xs text-slate-600">${esc(d.hora_inicio)} – ${esc(d.hora_fin)} (${d.duracion_cita_min || 45} min)</td>
                    <td class="px-4 py-3.5 text-center">
                        ${d.activo ? '<span class="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold px-2.5 py-0.5 rounded-full">Activo</span>' : '<span class="bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold px-2.5 py-0.5 rounded-full">Pausado</span>'}
                    </td>
                    <td class="px-4 py-3.5 text-right whitespace-nowrap">
                        <div class="flex justify-end gap-1.5">
                            <a href="/mi-clinica/mi-firma?doc_id=${d._id}" class="bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-[11px] font-bold px-2.5 py-1.5 rounded-lg">✍️ Firma</a>
                            <a href="/mi-clinica/panel?tab=horario&doc_horario=${d._id}" class="bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold px-2.5 py-1.5 rounded-lg">🕒 Horario</a>
                            <form action="/mi-clinica/doctores/${d._id}/reset-clave" method="POST" onsubmit="return confirm('¿Generar nueva clave temporal para ${esc(d.nombre)}?');"><button type="submit" class="bg-[#0B1120] text-white text-[11px] font-bold px-2.5 py-1.5 rounded-lg">🔑 Clave</button></form>
                            <form action="/mi-clinica/doctores/${d._id}/estado" method="POST"><button type="submit" class="bg-amber-100 text-amber-800 text-[11px] font-bold px-2.5 py-1.5 rounded-lg">${d.activo ? '⏸' : '▶'}</button></form>
                            ${doctores.length > 1 ? `<form action="/mi-clinica/doctores/${d._id}/eliminar" method="POST" onsubmit="return confirm('¿Eliminar este sillón/doctor?');"><button type="submit" class="bg-red-50 text-red-700 border border-red-200 text-[11px] font-bold px-2.5 py-1.5 rounded-lg">🗑</button></form>` : ''}
                        </div>
                    </td>
                </tr>`).join('');

            contenidoTab = `
                <div class="mb-6">
                    <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Equipo Clínico</span>
                    <h1 class="text-2xl font-extrabold text-slate-900">Doctores y Sillones de Atención (${doctores.length})</h1>
                    <p class="text-xs text-slate-500 mt-0.5">Cada especialista recibe su propio usuario, firma precargada y mini-panel para administrar su agenda y citas.</p>
                </div>
                ${bloqueCredDoc}
                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 mb-6">
                    <h2 class="text-xs font-extrabold text-slate-800 uppercase tracking-wider mb-3.5">➕ Agregar Nuevo Doctor / Sillón</h2>
                    <form action="/mi-clinica/doctores/crear" method="POST" class="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <input type="text" name="nombre" required placeholder="Nombre del Doctor (Ej: Dr. Carlos Ruiz) *" class="border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-semibold">
                        <input type="text" name="especialidad" value="Ortodoncia" placeholder="Especialidad" class="border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs">
                        <input type="text" name="sillon" value="Sillón ${doctores.length + 1}" placeholder="Nombre del sillón" class="border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-semibold">
                        <input type="text" name="telefono_whatsapp" placeholder="WhatsApp del doctor (opcional)" class="border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs">
                        <input type="text" name="usuario_acceso" placeholder="Usuario opcional (se genera automático)" class="border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs">
                        <button type="submit" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase rounded-xl px-4 py-2.5 transition">✨ Crear Doctor + Clave</button>
                    </form>
                </div>
                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold text-slate-400 uppercase">
                                    <th class="px-4 py-3">Doctor / Sillón</th>
                                    <th class="px-4 py-3">Usuario Mini-Panel</th>
                                    <th class="px-4 py-3">Jornada</th>
                                    <th class="px-4 py-3 text-center">Estado</th>
                                    <th class="px-4 py-3 text-right">Acciones</th>
                                </tr>
                            </thead>
                            <tbody>${filasDocs}</tbody>
                        </table>
                    </div>
                </div>`;
        }

        // --- TAB KIT QR ---
        if (tabActual === 'qr') {
            contenidoTab = `
                <div class="mb-6">
                    <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Generación de Leads</span>
                    <h1 class="text-2xl font-extrabold text-slate-900">Kit QR de Recepción y Enlace Público</h1>
                    <p class="text-xs text-slate-500 mt-0.5">Imprime tu QR en recepción o compártelo en redes para que tus pacientes agenden 24/7.</p>
                </div>
                <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                    <div class="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 text-center">
                        <p class="text-[11px] font-extrabold uppercase tracking-widest text-[#C5A059] mb-1">${esc(c.nombre)}</p>
                        <p class="text-xs text-slate-500 mb-4">Escanea para consultar tratamientos y agendar tu cita</p>
                        <div class="inline-block p-4 bg-white border-2 border-slate-200 rounded-2xl shadow-sm mb-4">
                            <img src="/mi-clinica/qr.png" alt="QR ${esc(c.nombre)}" class="w-56 h-56 mx-auto">
                        </div>
                        <div class="flex flex-col sm:flex-row gap-2 justify-center">
                            <a href="/mi-clinica/qr.png?download=1" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase px-4 py-2.5 rounded-xl transition">⬇️ Descargar QR PNG</a>
                            <a href="${esc(urlPublica)}" target="_blank" class="bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs px-4 py-2.5 rounded-xl transition">🌐 Abrir Web IA ↗</a>
                        </div>
                    </div>
                    <div class="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-5">
                        <div>
                            <label class="block text-[11px] font-extrabold text-slate-500 uppercase mb-1.5">Enlace directo para Instagram, Facebook y WhatsApp Business</label>
                            <div class="flex gap-2">
                                <input type="text" readonly value="${esc(urlPublica)}" id="inputUrlPub" class="flex-1 border border-slate-300 bg-slate-50 rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold text-sky-800">
                                <button type="button" onclick="navigator.clipboard.writeText(document.getElementById('inputUrlPub').value).then(()=>alert('✅ Enlace copiado'))" class="bg-[#0B1120] text-white text-xs font-bold px-4 rounded-xl">📋 Copiar</button>
                            </div>
                        </div>
                        <div class="bg-slate-50 border border-slate-200 rounded-xl p-4">
                            <p class="text-xs font-extrabold text-slate-800 mb-1.5">💡 Texto listo para tu biografía o respuesta automática de WhatsApp:</p>
                            <p class="text-xs text-slate-600 leading-relaxed">✨ ¡Hola! Consulta tratamientos de ortodoncia y reserva tu valoración 24/7 con nuestro Asistente Virtual aquí 👉 ${esc(urlPublica)}</p>
                        </div>
                    </div>
                </div>`;
        }

        // --- TAB PEDIR INSUMOS A FORESTADENT ---
        if (tabActual === 'insumos') {
            const waForesta = obtenerWhatsAppForestadent();
            const opcionesProductos = catalogoProductos.map(p =>
                `<option value="${esc(p.codigo + ' - ' + p.nombre)}">${esc(p.codigo)} · ${esc(p.nombre)} (Stock: ${p.stock_actual})</option>`
            ).join('');

            const alertaPedido = pedidoEnviado ? `
                <div class="bg-emerald-50 border-2 border-emerald-400 rounded-2xl p-5 mb-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <h3 class="text-sm font-extrabold text-emerald-950">✅ Pedido registrado en Forestadent Ecuador</h3>
                        <p class="text-xs text-emerald-800 mt-0.5">Ya ingresó a nuestra Torre de Control B2B. Pulsa el botón verde para confirmarlo directo por WhatsApp.</p>
                    </div>
                    <a href="https://wa.me/${waForesta}?text=${encodeURIComponent(pedidoEnviado.mensajeWa)}" target="_blank" class="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold px-5 py-3 rounded-xl shadow transition whitespace-nowrap">
                        📲 Confirmar por WhatsApp ahora
                    </a>
                </div>` : '';

            const tarjetaNivelBeneficio = !saldoIA.es_top ? `
                <div class="bg-amber-50/90 border border-amber-200 rounded-2xl p-4 mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div class="text-xs text-amber-950">
                        <p class="font-extrabold">👑 Duplica tus créditos IA gratis con tus compras</p>
                        <p class="mt-0.5 text-amber-900">Actualmente eres <strong>Aliado Regular (${saldoIA.limite} créditos IA · ${saldoIA.limite_fotos} fotos/mes)</strong>. Manteniendo compras frecuentes en Forestadent Ecuador subes a <strong>Cliente Top (500 créditos IA · 150 fotos/mes)</strong> sin mensualidad.</p>
                    </div>
                    <span class="text-[11px] font-extrabold bg-[#0B1120] text-[#C5A059] px-3 py-1.5 rounded-xl whitespace-nowrap">250 → 500 créditos</span>
                </div>` : `
                <div class="bg-emerald-50/80 border border-emerald-200 rounded-2xl p-4 mb-6 text-xs text-emerald-950">
                    <p class="font-extrabold">👑 Beneficio Activo: Cliente Top Forestadent</p>
                    <p class="mt-0.5 text-emerald-800">Disfrutas del cupo máximo bonificado: <strong>${saldoIA.limite} créditos IA/mes</strong> y <strong>${saldoIA.limite_fotos} fotos clínicas activas</strong> incluidos por tu fidelidad.</p>
                </div>`;

            contenidoTab = `
                <div class="mb-6">
                    <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Abastecimiento Directo B2B</span>
                    <h1 class="text-2xl font-extrabold text-slate-900">Pedir Insumos a Forestadent Ecuador</h1>
                    <p class="text-xs text-slate-500 mt-0.5">Solicita brackets, arcos, tubos o accesorios alemanes. Tu pedido entra directo a nuestra bandeja de despacho.</p>
                </div>
                ${tarjetaNivelBeneficio}
                ${alertaPedido}
                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-6">
                    <form action="/mi-clinica/pedir-insumos" method="POST" id="formPedidoForesta" class="space-y-4">
                        <datalist id="listaProductosForesta">${opcionesProductos}</datalist>
                        <div class="flex items-center justify-between">
                            <h2 class="text-sm font-extrabold text-slate-900">📦 Detalle de Productos Requeridos</h2>
                            <button type="button" onclick="agregarFilaInsumo()" class="bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold px-3.5 py-2 rounded-xl transition">➕ Agregar otra línea</button>
                        </div>
                        <div id="contenedorLineasInsumos" class="space-y-2.5">
                            <div class="grid grid-cols-12 gap-2 fila-insumo">
                                <input type="number" name="cantidades[]" min="1" value="1" required class="col-span-3 sm:col-span-2 border border-slate-300 rounded-xl px-3 py-2.5 text-xs font-extrabold text-center" placeholder="Cant.">
                                <input type="text" name="productos[]" list="listaProductosForesta" required class="col-span-9 sm:col-span-10 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs" placeholder="Escribe SKU o producto (Ej: BioQuick FACE .022, Tubos FACE, Arcos iniciales...)">
                            </div>
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Notas de entrega / dirección / urgencia (Opcional)</label>
                            <textarea name="notas_pedido" rows="2" placeholder="Ej: Enviar a ${esc(c.direccion || c.ciudad || 'consultorio')}..." class="w-full border border-slate-300 rounded-xl p-3 text-xs outline-none focus:border-[#C5A059]"></textarea>
                        </div>
                        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
                            <p class="text-[11px] text-slate-500">Solicitante: <strong>${esc(nombreUsuarioActivo)}</strong> · ${esc(c.nombre)} (${esc(c.ciudad)})</p>
                            <button type="submit" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase tracking-wider px-6 py-3 rounded-xl shadow transition">🚀 Enviar Pedido a Forestadent</button>
                        </div>
                    </form>
                </div>
                <script>
                    function agregarFilaInsumo() {
                        const cont = document.getElementById('contenedorLineasInsumos');
                        const row = document.createElement('div');
                        row.className = 'grid grid-cols-12 gap-2 fila-insumo';
                        row.innerHTML = '<input type="number" name="cantidades[]" min="1" value="1" required class="col-span-3 sm:col-span-2 border border-slate-300 rounded-xl px-3 py-2.5 text-xs font-extrabold text-center">' +
                            '<input type="text" name="productos[]" list="listaProductosForesta" required class="col-span-8 sm:col-span-9 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs" placeholder="Otro SKU o producto...">' +
                            '<button type="button" onclick="this.parentElement.remove()" class="col-span-1 bg-red-50 text-red-600 rounded-xl font-bold text-xs">✕</button>';
                        cont.appendChild(row);
                    }
                </script>`;
        }

        // --- TAB CONFIGURACIÓN ---
        if (tabActual === 'config' && esAdmin) {
            contenidoTab = `
                <div class="mb-6">
                    <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-[#C5A059] bg-[#0B1120] px-3 py-1 rounded-full mb-2">Identidad y Entrenamiento IA</span>
                    <h1 class="text-2xl font-extrabold text-slate-900">Personalizar mi Página Web, Logo e IA</h1>
                    <p class="text-xs text-slate-500 mt-0.5">Los cambios se reflejan al instante en tu página pública y en las respuestas del chatbot.</p>
                </div>
                <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-6">
                    <form action="/mi-clinica/guardar-config" method="POST" enctype="multipart/form-data" class="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        <div class="md:col-span-2 bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center gap-4">
                            <div class="flex-shrink-0">
                                ${c.logo_url
                                    ? `<img src="${esc(c.logo_url)}" alt="Logo actual" class="h-16 w-16 rounded-xl object-contain bg-white border border-slate-200 p-1 shadow-xs">`
                                    : `<div class="h-16 w-16 rounded-xl bg-[#0B1120] text-[#C5A059] font-extrabold flex items-center justify-center text-xl">${esc((c.nombre || 'C').charAt(0).toUpperCase())}</div>`}
                            </div>
                            <div class="flex-1 w-full space-y-2">
                                <label class="block text-[11px] font-extrabold text-slate-700 uppercase">Subir Logotipo (JPG, PNG o WEBP · Máx. 5 MB)</label>
                                <input type="file" name="logo_archivo" accept="image/*" class="w-full border border-slate-300 rounded-xl p-2 text-xs bg-white file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-[#0B1120] file:text-white">
                                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                                    <input type="url" name="logo_url" value="${esc(c.logo_url)}" placeholder="O pega una URL externa de imagen (opcional)" class="flex-1 border border-slate-300 rounded-xl px-3 py-1.5 text-xs bg-white">
                                    ${c.logo_url ? `<label class="inline-flex items-center gap-1.5 text-xs text-red-600 font-bold cursor-pointer"><input type="checkbox" name="eliminar_logo" value="1"><span>Quitar logo actual</span></label>` : ''}
                                </div>
                            </div>
                        </div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nombre comercial</label><input type="text" name="nombre" required value="${esc(c.nombre)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs font-semibold"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Doctor / Responsable</label><input type="text" name="responsable" value="${esc(c.responsable)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">WhatsApp de recepción</label><input type="text" name="telefono_whatsapp" required value="${esc(c.telefono_whatsapp)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs font-mono"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Ciudad</label><input type="text" name="ciudad" value="${esc(c.ciudad)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Dirección del consultorio</label><input type="text" name="direccion" value="${esc(c.direccion)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Texto visible de horarios</label><input type="text" name="horarios" value="${esc(c.horarios)}" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Color Principal</label><input type="color" name="color_primario" value="${esc(c.color_primario || '#0b1f38')}" class="w-full h-10 rounded-xl border border-slate-300 cursor-pointer"></div>
                        <div><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Color Acento</label><input type="color" name="color_acento" value="${esc(c.color_acento || '#cda434')}" class="w-full h-10 rounded-xl border border-slate-300 cursor-pointer"></div>
                        <div class="md:col-span-2"><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Servicios / Tratamientos (separados por coma)</label><textarea name="servicios" rows="2" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs">${esc(c.servicios)}</textarea></div>
                        <div class="md:col-span-2"><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Mensaje de bienvenida del chat</label><textarea name="mensaje_bienvenida" rows="2" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs">${esc(c.mensaje_bienvenida)}</textarea></div>
                        <div class="md:col-span-2"><label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Instrucciones extra para tu IA</label><textarea name="instrucciones_ia" rows="3" class="w-full border border-slate-300 rounded-xl p-2.5 text-xs">${esc(c.instrucciones_ia)}</textarea></div>
                        <div class="md:col-span-2 text-right pt-2"><button type="submit" class="bg-[#0B1120] hover:bg-slate-800 text-[#C5A059] font-extrabold text-xs uppercase tracking-wider px-6 py-3 rounded-xl shadow transition">💾 Guardar Configuración</button></div>
                    </form>
                </div>`;
        }

        const navItemCls = (tabKey) => tabActual === tabKey
            ? 'flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#C5A059] text-[#0B1120] font-extrabold shadow-md transition'
            : 'flex items-center justify-between px-3.5 py-2.5 rounded-xl text-slate-300 hover:bg-white/10 hover:text-white font-semibold transition';

        const colorBarraIA = saldoIA.porcentaje >= 90 ? 'bg-red-500' : saldoIA.porcentaje >= 75 ? 'bg-amber-400' : 'bg-emerald-400';

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Panel ERP & IA | ${esc(c.nombre)}</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
            <style>
                body { font-family: 'Inter', sans-serif; background: #F1F5F9; }
                @media (min-width: 1024px) { body { padding-left: 17.5rem; padding-right: 1.75rem; padding-top: 1.75rem; padding-bottom: 2.5rem; } }
                @media (max-width: 1023px) { body { padding-top: 4.75rem; padding-left: 1rem; padding-right: 1rem; padding-bottom: 2rem; } }
            </style>
        </head>
        <body class="min-h-screen text-slate-900">
            <header class="lg:hidden fixed top-0 left-0 right-0 bg-[#0B1120] text-white px-4 py-3 flex items-center justify-between border-b-2 border-[#C5A059] z-40 shadow-lg">
                <div class="truncate">
                    <p class="text-xs font-extrabold truncate">${esc(c.nombre)}</p>
                    <p class="text-[10px] text-[#C5A059] font-bold uppercase">${esc(etiquetaRol)}</p>
                </div>
                <div class="flex items-center gap-2">
                    <a href="/mi-clinica/logout" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-red-600 text-white">Salir</a>
                    <button type="button" onclick="toggleSbClinica()" class="p-2 rounded-lg bg-white/10 text-white">☰</button>
                </div>
            </header>

            <div id="bdClinica" onclick="toggleSbClinica()" class="fixed inset-0 bg-slate-950/60 z-40 hidden lg:hidden"></div>

            <aside id="sbClinica" class="fixed top-0 left-0 h-screen w-64 bg-[#0B1120] text-white border-r border-white/10 z-50 flex flex-col justify-between transform -translate-x-full lg:translate-x-0 transition-transform duration-200 shadow-2xl">
                <div class="p-4 border-b border-white/10">
                    <div class="flex items-center gap-3">
                        ${c.logo_url
                            ? `<img src="${esc(c.logo_url)}" alt="${esc(c.nombre)}" class="h-12 w-12 rounded-xl object-contain bg-white p-1 flex-shrink-0">`
                            : `<div class="h-12 w-12 rounded-xl bg-[#C5A059] text-[#0B1120] font-extrabold text-lg flex items-center justify-center flex-shrink-0">${esc((c.nombre || 'C').charAt(0).toUpperCase())}</div>`}
                        <div class="min-w-0">
                            <p class="text-xs font-extrabold text-white truncate">${esc(c.nombre)}</p>
                            <p class="text-[10px] text-[#C5A059] font-bold uppercase tracking-wider truncate">${esc(etiquetaRol)}</p>
                        </div>
                    </div>
                </div>

                <nav class="flex-1 overflow-y-auto px-3 py-4 space-y-1 text-xs">
                    <p class="px-3 pb-1 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">Mi Operación</p>
                    <a href="/mi-clinica/panel?tab=agenda" class="${navItemCls('agenda')}">
                        <span class="flex items-center gap-2.5"><span>📅</span><span>Agenda de Citas</span></span>
                        ${totalPendientesConf > 0 ? `<span class="bg-amber-400 text-[#0B1120] text-[10px] font-extrabold px-2 py-0.5 rounded-full">${totalPendientesConf}</span>` : ''}
                    </a>
                    <a href="/mi-clinica/panel?tab=pacientes" class="${navItemCls('pacientes')}">
                        <span class="flex items-center gap-2.5"><span>👥</span><span>Pacientes & Chat IA</span></span>
                    </a>
                    <a href="/mi-clinica/panel?tab=horario" class="${navItemCls('horario')}">
                        <span class="flex items-center gap-2.5"><span>🕒</span><span>Horarios y Bloqueos</span></span>
                    </a>
                    <a href="/mi-clinica/mi-firma" class="flex items-center justify-between px-3.5 py-2.5 rounded-xl text-slate-300 hover:bg-white/10 hover:text-white font-semibold transition">
                        <span class="flex items-center gap-2.5"><span>✍️</span><span>Mi Firma y Sello</span></span>
                    </a>
                    ${esAdmin ? `<a href="/mi-clinica/panel?tab=doctores" class="${navItemCls('doctores')}"><span class="flex items-center gap-2.5"><span>🦷</span><span>Doctores / Sillones</span></span></a>` : ''}

                    <p class="px-3 pt-4 pb-1 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">Crecimiento & B2B</p>
                    <a href="/mi-clinica/panel?tab=qr" class="${navItemCls('qr')}">
                        <span class="flex items-center gap-2.5"><span>📲</span><span>Kit QR & Enlace</span></span>
                    </a>
                    <a href="/mi-clinica/panel?tab=insumos" class="${navItemCls('insumos')}">
                        <span class="flex items-center gap-2.5"><span>📦</span><span>Pedir a Forestadent</span></span>
                    </a>
                    ${esAdmin ? `<a href="/mi-clinica/panel?tab=config" class="${navItemCls('config')}"><span class="flex items-center gap-2.5"><span>⚙️</span><span>Web, Logo e IA</span></span></a>` : ''}

                    <!-- Medidor Visible de Nivel y Créditos IA -->
                    <div class="mt-4 mx-1 p-3 rounded-xl bg-white/5 border border-white/10 space-y-2">
                        <div class="flex items-center justify-between">
                            <span class="text-[10px] font-extrabold uppercase tracking-wider ${saldoIA.es_top ? 'text-[#C5A059]' : 'text-slate-300'}">${saldoIA.es_top ? '👑 Cliente Top' : '⭐ Aliado Regular'}</span>
                            <span class="text-[10px] font-mono text-slate-400">${saldoIA.ym}</span>
                        </div>
                        <div>
                            <div class="flex justify-between text-[10px] font-bold mb-1">
                                <span class="text-slate-300">Créditos IA</span>
                                <span class="text-white">${saldoIA.usados} / ${saldoIA.limite}</span>
                            </div>
                            <div class="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">
                                <div class="${colorBarraIA} h-full" style="width:${saldoIA.porcentaje}%"></div>
                            </div>
                        </div>
                        <div class="flex justify-between text-[10px] text-slate-400">
                            <span>📸 Fotos activas</span>
                            <span class="text-slate-200 font-bold">${fotosActivas} / ${saldoIA.limite_fotos} (${pctFotos}%)</span>
                        </div>
                        ${!saldoIA.es_top
                            ? `<a href="/mi-clinica/panel?tab=insumos" class="block text-center text-[10px] font-extrabold text-[#C5A059] hover:underline pt-0.5">${saldoIA.porcentaje >= 75 ? '⚡ Sube a Top (500 cr.) →' : 'Más compras = 500 créditos →'}</a>`
                            : '<p class="text-[9px] text-slate-400 text-center">Bonificado por Forestadent Ecuador</p>'}
                    </div>
                </nav>

                <div class="p-4 border-t border-white/10 bg-black/25 space-y-2.5 text-xs">
                    <div class="flex items-center justify-between px-1">
                        <span class="text-[11px] font-bold text-slate-300 truncate">${esc(nombreUsuarioActivo)}</span>
                        <a href="${esc(urlPublica)}" target="_blank" class="text-[11px] font-bold text-[#C5A059] hover:underline">Web ↗</a>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <a href="/mi-clinica/cambiar-clave" class="text-center py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-[11px] transition">🔑 Clave</a>
                        <a href="${req.esModoSoporte ? '/mi-clinica/salir-soporte' : '/mi-clinica/logout'}" ${req.esModoSoporte ? '' : `onclick="return confirm('¿Cerrar sesión?');"`} class="text-center py-2 rounded-xl bg-red-500/20 hover:bg-red-600 text-red-200 hover:text-white font-bold text-[11px] border border-red-500/30 transition">${req.esModoSoporte ? '← Admin' : '🚪 Salir'}</a>
                    </div>
                </div>
            </aside>

            <main class="max-w-7xl mx-auto">
                ${bannerSoporte}
                ${bannerSoloLectura}
                ${bannerAnuncioGlobal}
                ${avisoSuperior}
                ${contenidoTab}
            </main>

            <script>
                function toggleSbClinica() {
                    const sb = document.getElementById('sbClinica');
                    const bd = document.getElementById('bdClinica');
                    const oculto = sb.classList.contains('-translate-x-full');
                    sb.classList.toggle('-translate-x-full', !oculto);
                    bd.classList.toggle('hidden', !oculto);
                }
            </script>
        </body>
        </html>`);
    } catch (error) {
        console.error('❌ Error en /mi-clinica/panel:', error);
        res.status(500).send('Error cargando tu panel.');
    }
});

// ==========================================
// 6. ACCIONES DE AGENDA, CITAS, HORARIOS Y BLOQUEOS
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
        res.redirect('/mi-clinica/panel?tab=agenda');
    } catch (e) {
        res.redirect('/mi-clinica/panel?tab=agenda');
    }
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
        res.redirect(`/mi-clinica/panel?tab=horario&doc_horario=${req.body.doc_horario || ''}`);
    } catch (e) {
        res.redirect('/mi-clinica/panel?tab=horario');
    }
});

// ==========================================
// 7. PACIENTES, DOCTORES, PEDIDOS B2B Y CONFIGURACIÓN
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
        res.redirect('/mi-clinica/panel?tab=pacientes');
    } catch (e) {
        res.redirect('/mi-clinica/panel?tab=pacientes');
    }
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
        res.redirect('/mi-clinica/panel?tab=pacientes');
    } catch (e) {
        res.redirect('/mi-clinica/panel?tab=pacientes');
    }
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
        res.redirect('/mi-clinica/panel?tab=doctores');
    } catch (e) {
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo crear el doctor.' };
        res.redirect('/mi-clinica/panel?tab=doctores');
    }
});

router.post('/mi-clinica/doctores/:id/estado', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const doc = await DoctorClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id });
        if (doc) { doc.activo = !doc.activo; await doc.save(); }
        res.redirect('/mi-clinica/panel?tab=doctores');
    } catch (e) { res.redirect('/mi-clinica/panel?tab=doctores'); }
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
        res.redirect('/mi-clinica/panel?tab=doctores');
    } catch (e) { res.redirect('/mi-clinica/panel?tab=doctores'); }
});

router.post('/mi-clinica/doctores/:id/eliminar', verificarSesionClinica, soloAdminClinica, requerirCuentaActiva, async (req, res) => {
    try {
        const total = await DoctorClinica.countDocuments({ clinica_id: req.clinica._id });
        if (total > 1) await DoctorClinica.findOneAndDelete({ _id: req.params.id, clinica_id: req.clinica._id });
        res.redirect('/mi-clinica/panel?tab=doctores');
    } catch (e) { res.redirect('/mi-clinica/panel?tab=doctores'); }
});

// Pedir insumos permanece SIEMPRE habilitado (incluso en Solo Lectura) para reactivar compras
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

        res.redirect('/mi-clinica/panel?tab=insumos');
    } catch (error) {
        console.error('❌ Error registrando pedido a Forestadent:', error);
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo enviar el pedido.' };
        res.redirect('/mi-clinica/panel?tab=insumos');
    }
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

        let mensajeOk = '✅ Configuración guardada. Tu página web, logo y Asistente IA ya están actualizados.';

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
        res.redirect('/mi-clinica/panel?tab=config');
    } catch (error) {
        console.error('❌ Error guardando configuración clínica:', error);
        req.session.alertaPanelClinica = { tipo: 'error', texto: 'No se pudo guardar la configuración.' };
        res.redirect('/mi-clinica/panel?tab=config');
    }
});

module.exports = router;