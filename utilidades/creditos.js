const {
    Clinica,
    ConfiguracionGlobal,
    VentaHistorica
} = require('../modelos/BaseDatos');
const { obtenerAhoraEcuador } = require('./agenda');

const NIVELES_ALIADO = {
    regular: { id: 'regular', nombre: 'Aliado Regular', creditos_ia: 250, limite_fotos: 60 },
    top: { id: 'top', nombre: 'Cliente Top', creditos_ia: 500, limite_fotos: 150 }
};

// Motor económico para chat web, WhatsApp y notas clínicas (~$0.00022 por consulta)
const MODELOS_CHAT_ECONOMICOS = [
    'gemini-2.5-flash-lite',
    'gemini-3.5-flash-lite',
    'gemini-flash-latest'
];

const COSTO_ESTIMADO_POR_CREDITO_USD = 0.00022;
const TOPE_GLOBAL_DEFAULT = Number(process.env.TOPE_GLOBAL_IA_MES || 85000);

let cacheConfigGlobal = null;
let cacheConfigExpira = 0;

function obtenerPeriodoActualYM() {
    return obtenerAhoraEcuador().fechaStr.slice(0, 7);
}

function obtenerDefaultsNivel(nivel) {
    return NIVELES_ALIADO[nivel === 'top' ? 'top' : 'regular'];
}

function obtenerEstadoCuentaNormalizado(clinica) {
    if (!clinica) return 'bloqueado';
    if (clinica.estado_cuenta === 'bloqueado' || clinica.activo === false) return 'bloqueado';
    if (clinica.estado_cuenta === 'solo_lectura') return 'solo_lectura';
    return 'activo';
}

function normalizarNombreQB(str) {
    return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function invalidarCacheConfigGlobal() {
    cacheConfigGlobal = null;
    cacheConfigExpira = 0;
}

async function obtenerConfigGlobal() {
    const ahora = Date.now();
    if (cacheConfigGlobal && ahora < cacheConfigExpira) return cacheConfigGlobal;

    let cfg = await ConfiguracionGlobal.findOne({ clave: 'global' }).lean();
    if (!cfg) {
        cfg = {
            clave: 'global',
            tope_global_ia_mes: TOPE_GLOBAL_DEFAULT,
            anuncio_activo: false,
            anuncio_titulo: '',
            anuncio_texto: '',
            anuncio_url: ''
        };
    }
    cacheConfigGlobal = cfg;
    cacheConfigExpira = ahora + 30000; // 30 seg en memoria
    return cfg;
}

function calcularSaldoCreditosMemoria(clinica) {
    const ymActual = obtenerPeriodoActualYM();
    const nivel = clinica.nivel_aliado === 'top' ? 'top' : 'regular';
    const defNivel = obtenerDefaultsNivel(nivel);
    const limite = Number(clinica.creditos_ia_limite) > 0 ? Number(clinica.creditos_ia_limite) : defNivel.creditos_ia;
    const usados = clinica.periodo_ia_ym === ymActual ? Number(clinica.creditos_ia_usados || 0) : 0;
    const disponibles = Math.max(0, limite - usados);
    const porcentaje = limite > 0 ? Math.min(100, Math.round((usados / limite) * 100)) : 100;

    return {
        ym: ymActual,
        nivel,
        nombre_nivel: defNivel.nombre,
        es_top: nivel === 'top',
        limite,
        usados,
        disponibles,
        porcentaje,
        limite_fotos: Number(clinica.limite_fotos) > 0 ? Number(clinica.limite_fotos) : defNivel.limite_fotos,
        tiene_clave_propia: Boolean((clinica.gemini_api_key_propia || '').trim())
    };
}

async function consumirCreditoIA(clinica) {
    const estadoCuenta = obtenerEstadoCuentaNormalizado(clinica);
    if (estadoCuenta !== 'activo') {
        return {
            permitido: false,
            motivo: estadoCuenta === 'solo_lectura'
                ? 'Cuenta en modo Solo Lectura. Regulariza tus compras con Forestadent para reactivar la IA.'
                : 'Cuenta suspendida.'
        };
    }

    const saldo = calcularSaldoCreditosMemoria(clinica);
    const esNuevoMes = clinica.periodo_ia_ym !== saldo.ym;

    // Clave Gemini propia de la clínica (costo $0 para Forestadent)
    if (saldo.tiene_clave_propia) {
        await Clinica.updateOne(
            { _id: clinica._id },
            esNuevoMes
                ? { $set: { periodo_ia_ym: saldo.ym, creditos_ia_usados: 1 } }
                : { $inc: { creditos_ia_usados: 1 } }
        ).catch(() => {});
        return { permitido: true, apiKey: clinica.gemini_api_key_propia.trim(), saldo };
    }

    if (saldo.disponibles <= 0) {
        return {
            permitido: false,
            motivo: `Agotaste tus ${saldo.limite} créditos IA de este mes (${saldo.nombre_nivel}).`
        };
    }

    const [cfgGlobal, aggGlobal] = await Promise.all([
        obtenerConfigGlobal(),
        Clinica.aggregate([
            { $match: { periodo_ia_ym: saldo.ym, gemini_api_key_propia: { $in: ['', null] } } },
            { $group: { _id: null, total: { $sum: '$creditos_ia_usados' } } }
        ])
    ]);

    const topeGlobal = Number(cfgGlobal.tope_global_ia_mes || TOPE_GLOBAL_DEFAULT);
    const usadosRedMes = aggGlobal[0]?.total || 0;
    if (usadosRedMes >= topeGlobal) {
        return {
            permitido: false,
            motivo: 'Capacidad global mensual de IA alcanzada temporalmente.'
        };
    }

    await Clinica.updateOne(
        { _id: clinica._id },
        esNuevoMes
            ? { $set: { periodo_ia_ym: saldo.ym, creditos_ia_usados: 1 } }
            : { $inc: { creditos_ia_usados: 1 } }
    );

    return {
        permitido: true,
        apiKey: process.env.GEMINI_API_KEY,
        saldo: {
            ...saldo,
            usados: saldo.usados + 1,
            disponibles: Math.max(0, saldo.disponibles - 1)
        }
    };
}

// Cruce rápido de compras QuickBooks de los últimos 180 días (1 sola agregación)
async function obtenerComprasQuickBooks180Dias() {
    const hace180Dias = new Date(Date.now() - (180 * 24 * 60 * 60 * 1000));
    const [resumen, clientesUnicos] = await Promise.all([
        VentaHistorica.aggregate([
            {
                $match: {
                    fecha: { $gte: hace180Dias },
                    es_retencion_impuesto: { $ne: true },
                    cliente: { $nin: ['', null] }
                }
            },
            {
                $group: {
                    _id: '$cliente',
                    total_180d: { $sum: '$monto' },
                    movimientos: { $sum: 1 },
                    ultima_compra: { $max: '$fecha' }
                }
            }
        ]),
        VentaHistorica.distinct('cliente', {
            es_retencion_impuesto: { $ne: true },
            cliente: { $nin: ['', null] }
        })
    ]);

    const mapa = {};
    for (const r of resumen) {
        const key = normalizarNombreQB(r._id);
        if (!key) continue;
        if (!mapa[key]) {
            mapa[key] = {
                cliente: r._id,
                total_180d: Number(r.total_180d || 0),
                movimientos: Number(r.movimientos || 0),
                ultima_compra: r.ultima_compra || null
            };
        } else {
            mapa[key].total_180d += Number(r.total_180d || 0);
            mapa[key].movimientos += Number(r.movimientos || 0);
            if (r.ultima_compra && (!mapa[key].ultima_compra || r.ultima_compra > mapa[key].ultima_compra)) {
                mapa[key].ultima_compra = r.ultima_compra;
            }
        }
    }

    const listaClientes = clientesUnicos
        .map(c => String(c || '').trim())
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, 'es'));

    return { mapa, listaClientes };
}

module.exports = {
    NIVELES_ALIADO,
    MODELOS_CHAT_ECONOMICOS,
    COSTO_ESTIMADO_POR_CREDITO_USD,
    TOPE_GLOBAL_DEFAULT,
    obtenerPeriodoActualYM,
    obtenerDefaultsNivel,
    obtenerEstadoCuentaNormalizado,
    normalizarNombreQB,
    invalidarCacheConfigGlobal,
    obtenerConfigGlobal,
    calcularSaldoCreditosMemoria,
    consumirCreditoIA,
    obtenerComprasQuickBooks180Dias
};