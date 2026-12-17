const express = require('express');
const router = express.Router();
const { htmlHead } = require('../vistas/Plantillas');

// ==========================================
// 1. PANTALLA VISUAL DE LOGIN (DISEÑO EJECUTIVO)
// ==========================================
router.get('/login', (req, res) => {
    if (req.session && req.session.adminLogueado) return res.redirect('/admin/dashboard');

    const errorMsg = req.query.error
        ? `<div class="bg-red-50 border border-red-200 text-red-700 text-xs font-bold px-4 py-3 rounded-xl mb-5 flex items-center gap-2"><span>⚠️</span><span>Credenciales incorrectas. Verifica tu usuario y contraseña.</span></div>`
        : '';

    res.send(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
        <title>Acceso Corporativo | Forestadent Ecuador</title>
        ${htmlHead}
    </head>
    <body class="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 flex items-center justify-center p-4">
        <div class="w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden border border-white/10">
            <div class="bg-forestaDark px-8 pt-8 pb-7 text-center border-b-4 border-forestaGold">
                <div class="flex items-center justify-center gap-3.5 mb-4">
                    <img src="/logo-forestadent-fondo-negro.png" alt="Forestadent Ecuador" class="h-12 w-auto object-contain flex-shrink-0" onerror="this.style.display='none'">
                    <div class="text-left border-l border-white/15 pl-3.5">
                        <p class="text-lg font-extrabold tracking-[0.18em] text-white leading-none">FORESTADENT</p>
                        <p class="text-[9px] text-forestaGold font-bold tracking-[0.22em] uppercase mt-1">German Precision</p>
                    </div>
                </div>
                <h1 class="text-lg font-extrabold uppercase text-white tracking-wider">Torre de Control</h1>
                <p class="text-[11px] text-forestaGold font-bold mt-1 tracking-widest uppercase">Forestadent B2B Ecuador</p>
            </div>

            <div class="p-8">
                ${errorMsg}
                <form action="/login" method="POST" class="space-y-4">
                    <div>
                        <label class="block text-[11px] font-extrabold text-slate-600 uppercase mb-1.5 tracking-wider">Usuario Corporativo</label>
                        <input type="text" name="usuario" required autocomplete="username" placeholder="Ingresa tu usuario" class="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-forestaGold focus:border-forestaGold outline-none transition">
                    </div>
                    <div>
                        <label class="block text-[11px] font-extrabold text-slate-600 uppercase mb-1.5 tracking-wider">Contraseña</label>
                        <input type="password" name="password" required autocomplete="current-password" placeholder="••••••••" class="w-full border border-slate-300 rounded-xl px-4 py-3 text-sm font-medium focus:ring-2 focus:ring-forestaGold focus:border-forestaGold outline-none transition">
                    </div>
                    <button type="submit" class="w-full bg-forestaDark hover:bg-slate-800 text-white font-extrabold py-3.5 rounded-xl mt-2 uppercase tracking-widest text-xs shadow-lg transition">
                        Ingresar a la Torre →
                    </button>
                </form>

                <div class="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
                    <span>Acceso exclusivo administrativo</span>
                    <a href="/" class="font-bold text-slate-600 hover:text-forestaGold transition">← Ir al portal público</a>
                </div>
            </div>
        </div>
    </body>
    </html>
    `);
});

// ==========================================
// 2. PROCESAR CREDENCIALES
// ==========================================
router.post('/login', (req, res) => {
    const { usuario, password } = req.body;

    if (usuario === 'nestor' && password === 'Foresta2026!') {
        req.session.adminLogueado = true;
        res.redirect('/admin/dashboard');
    } else {
        res.redirect('/login?error=1');
    }
});

// ==========================================
// 3. CERRAR SESIÓN
// ==========================================
router.get('/logout', (req, res) => {
    req.session.destroy(() => {
        res.redirect('/login');
    });
});

// ==========================================
// 4. EL CANDADO VIRTUAL (Middleware de seguridad)
// ==========================================
const verificarAutenticacion = (req, res, next) => {
    if (req.session && req.session.adminLogueado) {
        next();
    } else {
        res.redirect('/login');
    }
};

router.use('/admin', verificarAutenticacion);

// ==========================================
// 5. ARQUITECTURA MODULAR (Los módulos protegidos)
// ==========================================
router.use(require('./admin_pedidos'));
router.use(require('./admin_inventario'));
router.use(require('./admin_crm'));
router.use(require('./admin_broadcast'));
router.use(require('./admin_catalogo'));
router.use(require('./admin_clinicas'));
router.use(require('./admin_bi'));

module.exports = router;
