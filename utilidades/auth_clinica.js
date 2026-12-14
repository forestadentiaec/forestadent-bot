const { Clinica, DoctorClinica } = require('../modelos/BaseDatos');
const { obtenerEstadoCuentaNormalizado } = require('./creditos');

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

        const rutasExentasClave = ['/mi-clinica/cambiar-clave', '/mi-clinica/logout', '/mi-clinica/salir-soporte'];

        if (rol === 'doctor') {
            const doctor = await DoctorClinica.findOne({ _id: req.session.doctorId, clinica_id: clinica._id });
            if (!doctor || !doctor.activo) {
                delete req.session.clinicaId;
                delete req.session.clinicaRol;
                delete req.session.doctorId;
                return res.redirect('/mi-clinica/login?msg=Tu+usuario+de+doctor+est%C3%A1+pausado');
            }
            req.doctorActual = doctor;
            if (!esSoporte && doctor.debe_cambiar_password && !rutasExentasClave.includes(req.path)) {
                return res.redirect('/mi-clinica/cambiar-clave');
            }
        } else if (!esSoporte && clinica.debe_cambiar_password && !rutasExentasClave.includes(req.path)) {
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

module.exports = {
    normalizarTelefonoEC,
    obtenerUrlBase,
    obtenerWhatsAppForestadent,
    verificarSesionClinica,
    soloAdminClinica,
    requerirCuentaActiva
};