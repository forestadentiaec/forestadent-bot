const express = require('express');
const router = express.Router();
const multer = require('multer');
const { Producto, VentaHistorica, Usuario } = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');
const {
    parsearInventarioCSV,
    parsearVentasCSV,
    calcularPlanAbastecimiento
} = require('../utilidades/quickbooks_parser');

// ==========================================
// 1. CONFIGURACIÓN MULTER EN MEMORIA PARA CSV
// ==========================================
const uploadCSV = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 }
});

function recibirArchivoCSV(campo) {
    return (req, res, next) => {
        uploadCSV.single(campo)(req, res, (err) => {
            if (err) {
                req.errorCSV = err.code === 'LIMIT_FILE_SIZE'
                    ? 'El archivo CSV supera el límite de 15 MB.'
                    : (err.message || 'Error leyendo el archivo.');
            }
            next();
        });
    };
}

function decodificarBufferCSV(buffer) {
    const utf8 = buffer.toString('utf8');
    if (utf8.includes('\uFFFD')) {
        return buffer.toString('latin1');
    }
    return utf8;
}

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fmtUSD(num) {
    const n = Number(num || 0);
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function normalizarNombre(str) {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// ==========================================
// 2. MOTOR DE CÁLCULO COMERCIAL Y LOGÍSTICO
// ==========================================
async function construirDatosBI({ anioFiltro, leadTimeDias, mesesCobertura }) {
    if (!VentaHistorica || typeof VentaHistorica.distinct !== 'function') {
        throw new Error('El modelo VentaHistorica no está exportado en modelos/BaseDatos.js');
    }

    const aniosDisponiblesRaw = await VentaHistorica.distinct('anio');
    const aniosDisponibles = aniosDisponiblesRaw
        .map(Number)
        .filter(Number.isFinite)
        .sort((a, b) => b - a);

    const filtroVentas = {};
    if (anioFiltro && anioFiltro !== 'todos') {
        const anioNum = Number(anioFiltro);
        if (Number.isFinite(anioNum)) filtroVentas.anio = anioNum;
    }

    const [ventas, productos, usuariosCRM] = await Promise.all([
        VentaHistorica.find(filtroVentas).lean(),
        Producto.find().lean(),
        Usuario.find({}, { telefono: 1, nombre_whatsapp: 1 }).lean()
    ]);

    const mapaTelCRM = new Map();
    for (const u of usuariosCRM) {
        const key = normalizarNombre(u.nombre_whatsapp);
        if (key && u.telefono) mapaTelCRM.set(key, u.telefono);
    }

    let ventasComerciales = 0;
    let retencionesIsd = 0;
    let notasCredito = 0;
    const facturasSet = new Set();
    const clientesSet = new Set();

    const porMes = new Map();
    const porQuarter = new Map();
    const porSemestre = new Map();
    const porAnio = new Map();
    const porCliente = new Map();

    let fechaMin = null;
    let fechaMax = null;

    function sumarEnMapa(mapa, clave, monto, numDoc, cliente) {
        if (!mapa.has(clave)) {
            mapa.set(clave, {
                periodo: clave,
                ventas: 0,
                facturasSet: new Set(),
                clientesSet: new Set()
            });
        }
        const obj = mapa.get(clave);
        obj.ventas += monto;
        if (numDoc) obj.facturasSet.add(numDoc);
        if (cliente) obj.clientesSet.add(cliente);
    }

    for (const v of ventas) {
        const monto = Number(v.monto || 0);
        const f = v.fecha ? new Date(v.fecha) : null;

        if (f && (!fechaMin || f < fechaMin)) fechaMin = f;
        if (f && (!fechaMax || f > fechaMax)) fechaMax = f;

        if (v.es_retencion_impuesto) {
            retencionesIsd += monto;
            continue;
        }

        ventasComerciales += monto;
        if (v.tipo === 'Credit Memo' || monto < 0) notasCredito += monto;
        if (v.num_doc) facturasSet.add(v.num_doc);
        if (v.cliente) clientesSet.add(v.cliente);

        const claveMes = v.ym || 'Sin fecha';
        const claveQ = `${v.anio || ''}-${v.quarter || 'Q?'}`;
        const claveS = `${v.anio || ''}-${v.semester || 'S?'}`;
        const claveA = String(v.anio || 'Sin año');

        sumarEnMapa(porMes, claveMes, monto, v.num_doc, v.cliente);
        sumarEnMapa(porQuarter, claveQ, monto, v.num_doc, v.cliente);
        sumarEnMapa(porSemestre, claveS, monto, v.num_doc, v.cliente);
        sumarEnMapa(porAnio, claveA, monto, v.num_doc, v.cliente);

        const cliKey = v.cliente || 'Cliente General';
        if (!porCliente.has(cliKey)) {
            porCliente.set(cliKey, {
                cliente: cliKey,
                ventas: 0,
                facturasSet: new Set(),
                ultima_compra: f
            });
        }
        const cObj = porCliente.get(cliKey);
        cObj.ventas += monto;
        if (v.num_doc) cObj.facturasSet.add(v.num_doc);
        if (f && (!cObj.ultima_compra || f > cObj.ultima_compra)) {
            cObj.ultima_compra = f;
        }
    }

    function finalizarSeries(mapa) {
        const arr = Array.from(mapa.values())
            .sort((a, b) => a.periodo.localeCompare(b.periodo))
            .map(item => ({
                periodo: item.periodo,
                ventas: Number(item.ventas.toFixed(2)),
                facturas: item.facturasSet.size,
                clientes: item.clientesSet.size
            }));

        for (let i = 0; i < arr.length; i++) {
            if (i === 0 || arr[i - 1].ventas === 0) {
                arr[i].variacion_pct = null;
            } else {
                arr[i].variacion_pct = Number((((arr[i].ventas - arr[i - 1].ventas) / Math.abs(arr[i - 1].ventas)) * 100).toFixed(1));
            }
        }
        return arr;
    }

    const serieMensual = finalizarSeries(porMes);
    const serieTrimestral = finalizarSeries(porQuarter);
    const serieSemestral = finalizarSeries(porSemestre);
    const serieAnual = finalizarSeries(porAnio);

    const fechaCorte = fechaMax || new Date();
    const listaClientes = Array.from(porCliente.values()).map(c => {
        const diasSinCompra = c.ultima_compra
            ? Math.max(0, Math.round((fechaCorte.getTime() - c.ultima_compra.getTime()) / (1000 * 60 * 60 * 24)))
            : 999;
        const telMatch = mapaTelCRM.get(normalizarNombre(c.cliente)) || '';
        return {
            cliente: c.cliente,
            ventas: Number(c.ventas.toFixed(2)),
            facturas: c.facturasSet.size,
            share_pct: ventasComerciales > 0 ? Number(((c.ventas / ventasComerciales) * 100).toFixed(1)) : 0,
            ultima_compra: c.ultima_compra,
            dias_sin_compra: diasSinCompra,
            telefono_crm: telMatch
        };
    });

    const topClientes = [...listaClientes]
        .sort((a, b) => b.ventas - a.ventas)
        .slice(0, 15);

    const clientesDormidos = [...listaClientes]
        .filter(c => c.ventas >= 500 && c.dias_sin_compra >= 45)
        .sort((a, b) => b.ventas - a.ventas)
        .slice(0, 20);

    const diasVentana = (fechaMin && fechaMax)
        ? Math.max(1, Math.round((fechaMax.getTime() - fechaMin.getTime()) / (1000 * 60 * 60 * 24)) + 1)
        : 30;
    const mesesVentana = Math.max(1, diasVentana / 30.4375);

    const planLogistico = calcularPlanAbastecimiento({
        productos,
        ventasHistoricas: ventas,
        mesesVentanaVentas: mesesVentana,
        leadTimeDias,
        mesesCoberturaObjetivo: mesesCobertura
    });

    return {
        aniosDisponibles,
        resumenComercial: {
            total_registros: ventas.length,
            ventas_comerciales: Number(ventasComerciales.toFixed(2)),
            retenciones_isd: Number(retencionesIsd.toFixed(2)),
            total_neto_qb: Number((ventasComerciales + retencionesIsd).toFixed(2)),
            notas_credito: Number(notasCredito.toFixed(2)),
            total_facturas: facturasSet.size,
            clientes_unicos: clientesSet.size,
            ticket_promedio: facturasSet.size > 0 ? Number((ventasComerciales / facturasSet.size).toFixed(2)) : 0,
            fecha_min: fechaMin,
            fecha_max: fechaMax,
            meses_ventana: Number(mesesVentana.toFixed(2))
        },
        series: {
            mensual: serieMensual,
            trimestral: serieTrimestral,
            semestral: serieSemestral,
            anual: serieAnual
        },
        topClientes,
        clientesDormidos,
        planLogistico
    };
}

// ==========================================
// 3. VISTA PRINCIPAL: /admin/bi (DISEÑO PRO)
// ==========================================
router.get('/admin/bi', async (req, res) => {
    try {
        const anioFiltro = (req.query.anio || 'todos').trim();
        const leadTimeDias = Math.max(1, Number(req.query.lead_time || 45));
        const mesesCobertura = Math.max(0.5, Number(req.query.cobertura || 3));

        const datos = await construirDatosBI({
            anioFiltro,
            leadTimeDias,
            mesesCobertura
        });

        const alerta = req.session.alertaBI || null;
        delete req.session.alertaBI;

        const rc = datos.resumenComercial;
        const pl = datos.planLogistico;

        const bloqueAlerta = alerta ? `
            <div class="mb-6 px-5 py-4 rounded-2xl border ${alerta.tipo === 'error' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-900'} text-sm font-semibold shadow-xs flex items-center gap-3">
                <span class="text-lg">${alerta.tipo === 'error' ? '⚠️' : '✅'}</span>
                <span>${esc(alerta.texto)}</span>
            </div>
        ` : '';

        const opcionesAnio = [
            `<option value="todos" ${anioFiltro === 'todos' ? 'selected' : ''}>Todos los años</option>`,
            ...datos.aniosDisponibles.map(a => `<option value="${a}" ${String(a) === anioFiltro ? 'selected' : ''}>Año ${a}</option>`)
        ].join('');

        const filasLogistica = pl.filas.map(f => {
            let badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">Óptimo</span>';
            let rowCls = 'hover:bg-slate-50/80 border-b border-slate-100';
            if (f.estado === 'critico') {
                badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-red-100 text-red-700 border border-red-200">Crítico</span>';
                rowCls = 'bg-red-50/35 hover:bg-red-50/70 border-b border-red-100';
            } else if (f.estado === 'negativo') {
                badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-200 text-rose-900 border border-rose-300">Negativo</span>';
                rowCls = 'bg-rose-50/50 hover:bg-rose-50 border-b border-rose-100';
            } else if (f.estado === 'reponer') {
                badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">Reponer</span>';
                rowCls = 'bg-amber-50/25 hover:bg-amber-50/60 border-b border-amber-100';
            } else if (f.estado === 'sin_rotacion') {
                badge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">Sin rotación</span>';
            }

            const cobTxt = f.meses_cobertura === null ? 'Sin venta' : `${f.meses_cobertura.toFixed(1)} m`;

            return `
            <tr class="${rowCls} fila-logistica transition" data-sku="${esc(f.sku.toLowerCase())}" data-nombre="${esc(f.nombre.toLowerCase())}" data-estado="${esc(f.estado)}">
                <td class="px-4 py-3">
                    <div class="font-extrabold text-xs text-slate-900 font-mono">${esc(f.sku)}</div>
                    <div class="text-xs text-slate-600 truncate max-w-xs" title="${esc(f.nombre)}">${esc(f.nombre)}</div>
                    <div class="text-[10px] text-slate-400 uppercase font-semibold">${esc(f.categoria)}</div>
                </td>
                <td class="px-4 py-3 text-center font-extrabold text-sm ${f.stock_actual <= 0 ? 'text-red-700' : 'text-slate-800'}">${f.stock_actual}</td>
                <td class="px-4 py-3 text-center text-xs font-semibold text-slate-700">${f.venta_mensual.toFixed(1)} / mes</td>
                <td class="px-4 py-3 text-center text-xs font-extrabold ${f.meses_cobertura !== null && f.meses_cobertura < 2 ? 'text-red-700' : 'text-slate-700'}">${cobTxt}</td>
                <td class="px-4 py-3 text-right text-xs font-bold text-slate-800">${fmtUSD(f.facturacion_2026)}</td>
                <td class="px-4 py-3 text-center">${badge}</td>
                <td class="px-4 py-3 text-center">
                    ${f.pedido_sugerido > 0
                        ? `<span class="inline-block bg-forestaDark text-forestaGold font-extrabold text-xs px-3 py-1 rounded-lg shadow-xs">${f.pedido_sugerido} uds</span>`
                        : '<span class="text-xs text-slate-400">—</span>'}
                </td>
            </tr>`;
        }).join('');

        const filasTopClientes = datos.topClientes.map((c, idx) => `
            <tr class="border-b border-slate-100 hover:bg-slate-50 transition">
                <td class="px-4 py-3 text-xs font-extrabold text-slate-400">#${idx + 1}</td>
                <td class="px-4 py-3 text-xs font-bold text-slate-900">${esc(c.cliente)}</td>
                <td class="px-4 py-3 text-center text-xs text-slate-600">${c.facturas}</td>
                <td class="px-4 py-3 text-right text-xs font-extrabold text-slate-900">${fmtUSD(c.ventas)}</td>
                <td class="px-4 py-3 text-right text-xs font-semibold text-slate-500">${c.share_pct}%</td>
            </tr>
        `).join('');

        const filasDormidos = datos.clientesDormidos.length > 0 ? datos.clientesDormidos.map(c => {
            const fechaUlt = c.ultima_compra ? new Date(c.ultima_compra).toLocaleDateString('es-EC') : 'N/D';
            const btnWa = c.telefono_crm
                ? `<a href="https://wa.me/${esc(c.telefono_crm)}?text=${encodeURIComponent(`Hola ${c.cliente}, te saludamos desde Forestadent Ecuador. Queremos saber cómo van tus casos clínicos y si necesitas reposición de brackets, arcos o tubos esta semana.`)}" target="_blank" class="bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg transition">WhatsApp</a>`
                : '<span class="text-[11px] text-slate-400">Sin tel. en CRM</span>';
            return `
            <tr class="border-b border-slate-100 hover:bg-amber-50/40 transition">
                <td class="px-4 py-3">
                    <div class="text-xs font-bold text-slate-900">${esc(c.cliente)}</div>
                    <div class="text-[11px] text-slate-500">Última compra: ${esc(fechaUlt)}</div>
                </td>
                <td class="px-4 py-3 text-center">
                    <span class="bg-amber-100 text-amber-800 font-bold text-[11px] px-2.5 py-0.5 rounded-full">${c.dias_sin_compra} días</span>
                </td>
                <td class="px-4 py-3 text-right text-xs font-extrabold text-slate-800">${fmtUSD(c.ventas)}</td>
                <td class="px-4 py-3 text-right">${btnWa}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="4" class="p-8 text-center text-xs text-slate-400">No se detectaron clientes con compras mayores a $500 inactivos por más de 45 días.</td></tr>`;

        const seriesJson = JSON.stringify(datos.series).replace(/</g, '\\u003c');
        const rangoTexto = rc.fecha_min && rc.fecha_max
            ? `${new Date(rc.fecha_min).toLocaleDateString('es-EC')} al ${new Date(rc.fecha_max).toLocaleDateString('es-EC')} (${rc.meses_ventana} meses)`
            : 'Sin datos cargados todavía';

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>BI Comercial & Pedidos Alemania | Forestadent</title>
            ${htmlHead}
            <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
            <style>
                @media print {
                    body { background: white !important; }
                    body * { visibility: hidden; }
                    #cajaInformeIA, #cajaInformeIA * { visibility: visible; }
                    #cajaInformeIA { position: absolute; left: 0; top: 0; width: 100%; border: none !important; box-shadow: none !important; }
                    .hide-on-print { display: none !important; }
                }
            </style>
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}

            <div class="max-w-7xl mx-auto">
                ${bloqueAlerta}

                <!-- ENCABEZADO PRINCIPAL -->
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6 hide-on-print">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Módulo Gerencial QuickBooks + IA</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Inteligencia Comercial & Pedidos Alemania</h1>
                        <p class="text-xs text-slate-500 mt-1">Período cargado: <strong class="text-slate-700">${esc(rangoTexto)}</strong> · ${rc.total_registros.toLocaleString('en-US')} registros</p>
                    </div>
                    <div class="flex flex-wrap gap-2.5">
                        <button type="button" onclick="generarInformeIA()" id="btnInformeIA" class="bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold px-5 py-3 rounded-xl shadow-sm transition flex items-center gap-2">
                            <span>🧠</span><span>Generar Informe Ejecutivo IA</span>
                        </button>
                        <a href="/admin/bi/exportar-pedido?anio=${encodeURIComponent(anioFiltro)}&lead_time=${leadTimeDias}&cobertura=${mesesCobertura}" class="bg-forestaDark hover:bg-slate-800 text-white text-xs font-bold px-5 py-3 rounded-xl shadow-sm transition flex items-center gap-2">
                            <span>⬇️</span><span>Exportar Pedido Alemania (.CSV)</span>
                        </a>
                    </div>
                </div>

                <!-- CARGADORES QUICKBOOKS (PASO 1 Y PASO 2) -->
                <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6 hide-on-print">
                    <form action="/admin/bi/importar-inventario" method="POST" enctype="multipart/form-data" class="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3">
                        <div class="flex items-start justify-between gap-2">
                            <div>
                                <p class="text-xs font-extrabold text-slate-900 uppercase tracking-wide">1. Actualizar Inventario (INVENTARIO.csv)</p>
                                <p class="text-xs text-slate-500 mt-0.5">Sincroniza existencias reales desde QuickBooks en todo el sistema.</p>
                            </div>
                            <span class="text-xs font-bold bg-sky-50 text-sky-700 px-2.5 py-1 rounded-lg">Stock</span>
                        </div>
                        <div class="flex flex-col sm:flex-row gap-2">
                            <input type="file" name="archivo_inventario" accept=".csv,text/csv" required class="flex-1 text-xs bg-slate-50 border border-slate-200 rounded-xl p-2 file:mr-3 file:py-1 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-sky-700 file:text-white">
                            <button type="submit" class="bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl whitespace-nowrap transition">Subir CSV</button>
                        </div>
                        <label class="inline-flex items-center gap-2 text-[11px] text-slate-600 font-medium cursor-pointer">
                            <input type="checkbox" name="marcar_ausentes_cero" value="1" checked class="rounded border-slate-300">
                            <span>Marcar en stock 0 los SKUs ausentes en este archivo (recomendado)</span>
                        </label>
                    </form>

                    <form action="/admin/bi/importar-ventas" method="POST" enctype="multipart/form-data" class="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col gap-3">
                        <div class="flex items-start justify-between gap-2">
                            <div>
                                <p class="text-xs font-extrabold text-slate-900 uppercase tracking-wide">2. Cargar Ventas (VENTAS.csv)</p>
                                <p class="text-xs text-slate-500 mt-0.5">Omite duplicados automáticamente y separa retenciones e ISD.</p>
                            </div>
                            <span class="text-xs font-bold bg-amber-50 text-amber-800 px-2.5 py-1 rounded-lg">Ventas</span>
                        </div>
                        <div class="flex flex-col sm:flex-row gap-2">
                            <input type="file" name="archivo_ventas" accept=".csv,text/csv" required class="flex-1 text-xs bg-slate-50 border border-slate-200 rounded-xl p-2 file:mr-3 file:py-1 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-forestaGold file:text-forestaDark">
                            <button type="submit" class="bg-forestaGold hover:bg-amber-600 text-forestaDark hover:text-white text-xs font-extrabold px-4 py-2.5 rounded-xl whitespace-nowrap transition">Subir CSV</button>
                        </div>
                        <p class="text-[11px] text-slate-500">Puedes subir cierres semanales o mensuales cuando quieras.</p>
                    </form>
                </div>

                <!-- CONTENEDOR DEL INFORME EJECUTIVO IA -->
                <div id="cajaInformeIA" class="hidden bg-white rounded-2xl shadow-md border-2 border-purple-200 p-6 md:p-8 mb-6">
                    <div class="flex justify-between items-center border-b border-slate-100 pb-4 mb-5">
                        <div>
                            <h3 class="text-lg font-extrabold text-purple-950 uppercase tracking-wide">📑 Informe Gerencial Comercial & Logístico (IA)</h3>
                            <p class="text-xs text-slate-500">Forestadent Ecuador · Datos auditados de QuickBooks · ${new Date().toLocaleDateString('es-EC')}</p>
                        </div>
                        <div class="flex gap-2 hide-on-print">
                            <button type="button" onclick="window.print()" class="bg-forestaDark text-white text-xs font-bold px-4 py-2 rounded-xl hover:bg-slate-800">🖨️ Imprimir / PDF</button>
                            <button type="button" onclick="document.getElementById('cajaInformeIA').classList.add('hidden')" class="bg-slate-100 text-slate-600 text-xs font-bold px-3 py-2 rounded-xl hover:bg-slate-200">✕</button>
                        </div>
                    </div>
                    <div id="contenidoInformeIA" class="text-sm text-slate-700 leading-relaxed space-y-2"></div>
                </div>

                <!-- TARJETAS KPI -->
                <div class="grid grid-cols-2 lg:grid-cols-6 gap-4 mb-6 hide-on-print">
                    <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Ventas Comerciales</p>
                        <p class="text-xl font-extrabold text-slate-900 mt-1.5">${fmtUSD(rc.ventas_comerciales)}</p>
                        <p class="text-[11px] text-slate-500 mt-1">Sin retenciones/ISD</p>
                    </div>
                    <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Retenciones / ISD</p>
                        <p class="text-xl font-extrabold text-amber-700 mt-1.5">${fmtUSD(rc.retenciones_isd)}</p>
                        <p class="text-[11px] text-slate-500 mt-1">Neto QB: ${fmtUSD(rc.total_neto_qb)}</p>
                    </div>
                    <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Facturas / Ticket</p>
                        <p class="text-xl font-extrabold text-sky-800 mt-1.5">${rc.total_facturas}</p>
                        <p class="text-[11px] text-slate-500 mt-1">Prom: ${fmtUSD(rc.ticket_promedio)}</p>
                    </div>
                    <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Clientes Activos</p>
                        <p class="text-xl font-extrabold text-emerald-700 mt-1.5">${rc.clientes_unicos}</p>
                        <p class="text-[11px] text-slate-500 mt-1">Dormidos: ${datos.clientesDormidos.length}</p>
                    </div>
                    <div class="bg-red-50/70 rounded-2xl p-4 border border-red-200 shadow-xs">
                        <p class="text-[10px] font-bold text-red-600 uppercase tracking-wider">SKUs Críticos / Neg.</p>
                        <p class="text-xl font-extrabold text-red-700 mt-1.5">${pl.resumen.criticos + pl.resumen.negativos}</p>
                        <p class="text-[11px] text-red-600 mt-1">Por reponer: ${pl.resumen.reponer}</p>
                    </div>
                    <div class="bg-forestaDark text-white rounded-2xl p-4 border border-forestaGold/40 shadow-xs">
                        <p class="text-[10px] font-bold text-forestaGold uppercase tracking-wider">Pedido Sugerido DE</p>
                        <p class="text-xl font-extrabold text-white mt-1.5">${pl.resumen.unidades_a_pedir.toLocaleString('en-US')} uds</p>
                        <p class="text-[11px] text-slate-300 mt-1">LT ${leadTimeDias}d · Cob ${mesesCobertura}m</p>
                    </div>
                </div>

                <!-- EVOLUCIÓN COMERCIAL -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 p-6 mb-6 hide-on-print">
                    <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5">
                        <div>
                            <h2 class="text-base font-extrabold text-slate-900">📊 Evolución de Ventas Comerciales</h2>
                            <p class="text-xs text-slate-500">Cambia de perspectiva entre Mes, Quarter, Semestre y Año.</p>
                        </div>
                        <div class="inline-flex rounded-xl border border-slate-200 p-1 bg-slate-50" id="tabsPeriodo">
                            <button type="button" onclick="cambiarVistaPeriodo('mensual', this)" class="tab-btn px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-forestaDark text-white transition">Mensual</button>
                            <button type="button" onclick="cambiarVistaPeriodo('trimestral', this)" class="tab-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 transition">Quarter</button>
                            <button type="button" onclick="cambiarVistaPeriodo('semestral', this)" class="tab-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 transition">Semestre</button>
                            <button type="button" onclick="cambiarVistaPeriodo('anual', this)" class="tab-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 transition">Año</button>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                        <div class="lg:col-span-7 bg-slate-50 rounded-2xl p-4 border border-slate-100">
                            <canvas id="graficoVentasBI" height="220"></canvas>
                        </div>
                        <div class="lg:col-span-5 overflow-x-auto max-h-[340px] overflow-y-auto border border-slate-200 rounded-2xl">
                            <table class="w-full text-left border-collapse">
                                <thead class="sticky top-0 bg-slate-100 text-[10px] font-extrabold text-slate-500 uppercase">
                                    <tr>
                                        <th class="px-3 py-2.5">Período</th>
                                        <th class="px-3 py-2.5 text-right">Ventas</th>
                                        <th class="px-3 py-2.5 text-center">Fact.</th>
                                        <th class="px-3 py-2.5 text-center">Cli.</th>
                                        <th class="px-3 py-2.5 text-right">Var %</th>
                                    </tr>
                                </thead>
                                <tbody id="tablaPeriodosBody"></tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <!-- TOP CLIENTES + CLIENTES DORMIDOS -->
                <div class="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6 hide-on-print">
                    <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                        <div class="px-5 py-4 border-b border-slate-100 bg-slate-50/70">
                            <h3 class="text-sm font-extrabold text-slate-900">🏆 Top 15 Clientes por Facturación</h3>
                        </div>
                        <div class="overflow-x-auto max-h-[380px] overflow-y-auto">
                            <table class="w-full text-left border-collapse">
                                <thead class="sticky top-0 bg-white border-b border-slate-200 text-[10px] font-extrabold text-slate-400 uppercase">
                                    <tr>
                                        <th class="px-4 py-3">#</th>
                                        <th class="px-4 py-3">Cliente / Institución</th>
                                        <th class="px-4 py-3 text-center">Fact.</th>
                                        <th class="px-4 py-3 text-right">Ventas</th>
                                        <th class="px-4 py-3 text-right">Peso</th>
                                    </tr>
                                </thead>
                                <tbody>${filasTopClientes || '<tr><td colspan="5" class="p-8 text-center text-xs text-slate-400">Carga tu CSV de ventas para ver el ranking.</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>

                    <div class="bg-white rounded-2xl shadow-xs border border-amber-200 overflow-hidden">
                        <div class="px-5 py-4 border-b border-amber-100 bg-amber-50/60">
                            <h3 class="text-sm font-extrabold text-amber-950">⏰ Radar de Clientes Dormidos (+45 días · &gt;$500)</h3>
                        </div>
                        <div class="overflow-x-auto max-h-[380px] overflow-y-auto">
                            <table class="w-full text-left border-collapse">
                                <thead class="sticky top-0 bg-white border-b border-slate-200 text-[10px] font-extrabold text-slate-400 uppercase">
                                    <tr>
                                        <th class="px-4 py-3">Cliente</th>
                                        <th class="px-4 py-3 text-center">Inactividad</th>
                                        <th class="px-4 py-3 text-right">Histórico</th>
                                        <th class="px-4 py-3 text-right">Acción</th>
                                    </tr>
                                </thead>
                                <tbody>${filasDormidos}</tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <!-- PLANIFICADOR LOGÍSTICO ALEMANIA -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden hide-on-print">
                    <div class="p-6 border-b border-slate-100">
                        <div class="flex flex-col lg:flex-row lg:items-end justify-between gap-4 mb-5">
                            <div>
                                <h3 class="text-base font-extrabold text-slate-900">🇩🇪 Planificador de Pedidos a Forestadent Alemania</h3>
                                <p class="text-xs text-slate-500 mt-1">Cruza stock actual contra velocidad real de venta · ${pl.resumen.sin_rotacion} SKUs sin rotación.</p>
                            </div>
                            <form method="GET" action="/admin/bi" class="flex flex-wrap items-end gap-2.5 bg-slate-50 p-3 rounded-xl border border-slate-200">
                                <div>
                                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Año</label>
                                    <select name="anio" class="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-bold bg-white">${opcionesAnio}</select>
                                </div>
                                <div>
                                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Lead Time (días)</label>
                                    <input type="number" name="lead_time" min="7" max="180" value="${leadTimeDias}" class="w-20 border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-bold text-center bg-white">
                                </div>
                                <div>
                                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Cobertura (meses)</label>
                                    <input type="number" step="0.5" name="cobertura" min="1" max="12" value="${mesesCobertura}" class="w-20 border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-bold text-center bg-white">
                                </div>
                                <button type="submit" class="bg-forestaDark text-white text-xs font-bold px-4 py-1.5 rounded-lg hover:bg-slate-800 transition">Recalcular</button>
                            </form>
                        </div>

                        <div class="flex flex-col md:flex-row gap-3">
                            <input type="text" id="buscarLogistica" onkeyup="filtrarLogistica()" placeholder="🔍 Buscar por SKU o descripción..." class="flex-1 border border-slate-300 rounded-xl px-4 py-2.5 text-xs font-medium outline-none focus:border-forestaGold">
                            <select id="filtroEstadoLog" onchange="filtrarLogistica()" class="border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-bold bg-white md:w-64">
                                <option value="todos">Todos los SKUs (${pl.resumen.total_skus})</option>
                                <option value="critico">🚨 Solo Críticos (${pl.resumen.criticos})</option>
                                <option value="negativo">⚠️ Stock Negativo (${pl.resumen.negativos})</option>
                                <option value="reponer">🟠 Por Reponer (${pl.resumen.reponer})</option>
                                <option value="sin_rotacion">🧊 Sin Rotación (${pl.resumen.sin_rotacion})</option>
                                <option value="optimo">🟢 Óptimos</option>
                            </select>
                        </div>
                    </div>

                    <div class="overflow-x-auto max-h-[540px] overflow-y-auto">
                        <table class="w-full text-left border-collapse">
                            <thead class="sticky top-0 bg-slate-50 border-b border-slate-200 text-[10px] font-extrabold text-slate-500 uppercase">
                                <tr>
                                    <th class="px-4 py-3">SKU & Producto</th>
                                    <th class="px-4 py-3 text-center">Stock</th>
                                    <th class="px-4 py-3 text-center">Velocidad</th>
                                    <th class="px-4 py-3 text-center">Cobertura</th>
                                    <th class="px-4 py-3 text-right">Facturación</th>
                                    <th class="px-4 py-3 text-center">Estado</th>
                                    <th class="px-4 py-3 text-center">Pedido Sugerido</th>
                                </tr>
                            </thead>
                            <tbody>${filasLogistica || '<tr><td colspan="7" class="p-10 text-center text-xs text-slate-400">Carga INVENTARIO.csv y VENTAS.csv arriba para activar el planificador logístico.</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <script>
                const SERIES_BI = ${seriesJson};
                let chartBI = null;

                function formatoMoneda(v) {
                    return '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                }

                function cambiarVistaPeriodo(clave, boton) {
                    document.querySelectorAll('#tabsPeriodo .tab-btn').forEach(b => {
                        b.classList.remove('bg-forestaDark', 'text-white', 'font-extrabold');
                        b.classList.add('text-slate-600', 'font-semibold');
                    });
                    if (boton) {
                        boton.classList.remove('text-slate-600', 'font-semibold');
                        boton.classList.add('bg-forestaDark', 'text-white', 'font-extrabold');
                    }

                    const arr = SERIES_BI[clave] || [];
                    const tbody = document.getElementById('tablaPeriodosBody');
                    tbody.innerHTML = arr.length ? arr.map(r => {
                        const varTxt = r.variacion_pct === null
                            ? '<span class="text-slate-400">—</span>'
                            : (r.variacion_pct >= 0
                                ? '<span class="text-emerald-700 font-bold">+' + r.variacion_pct + '%</span>'
                                : '<span class="text-red-600 font-bold">' + r.variacion_pct + '%</span>');
                        return '<tr class="border-b border-slate-100 text-xs hover:bg-slate-50">' +
                            '<td class="px-3 py-2.5 font-bold text-slate-800">' + r.periodo + '</td>' +
                            '<td class="px-3 py-2.5 text-right font-extrabold text-slate-900">' + formatoMoneda(r.ventas) + '</td>' +
                            '<td class="px-3 py-2.5 text-center text-slate-600">' + r.facturas + '</td>' +
                            '<td class="px-3 py-2.5 text-center text-slate-600">' + r.clientes + '</td>' +
                            '<td class="px-3 py-2.5 text-right">' + varTxt + '</td>' +
                        '</tr>';
                    }).join('') : '<tr><td colspan="5" class="p-6 text-center text-xs text-slate-400">Sin datos cargados.</td></tr>';

                    const ctx = document.getElementById('graficoVentasBI').getContext('2d');
                    if (chartBI) chartBI.destroy();
                    chartBI = new Chart(ctx, {
                        type: 'bar',
                        data: {
                            labels: arr.map(r => r.periodo),
                            datasets: [{
                                label: 'Ventas Comerciales (USD)',
                                data: arr.map(r => r.ventas),
                                backgroundColor: '#0F172A',
                                hoverBackgroundColor: '#C5A059',
                                borderRadius: 8
                            }]
                        },
                        options: {
                            responsive: true,
                            plugins: {
                                legend: { display: false },
                                tooltip: {
                                    callbacks: {
                                        label: (c) => 'Ventas: ' + formatoMoneda(c.raw)
                                    }
                                }
                            },
                            scales: {
                                y: {
                                    beginAtZero: true,
                                    ticks: { callback: (val) => '$' + Number(val).toLocaleString('en-US') }
                                }
                            }
                        }
                    });
                }

                function filtrarLogistica() {
                    const q = (document.getElementById('buscarLogistica').value || '').toLowerCase();
                    const est = document.getElementById('filtroEstadoLog').value;
                    document.querySelectorAll('.fila-logistica').forEach(tr => {
                        const matchTxt = !q || tr.dataset.sku.includes(q) || tr.dataset.nombre.includes(q);
                        const matchEst = est === 'todos' || tr.dataset.estado === est;
                        tr.style.display = (matchTxt && matchEst) ? '' : 'none';
                    });
                }

                async function generarInformeIA() {
                    const caja = document.getElementById('cajaInformeIA');
                    const cont = document.getElementById('contenidoInformeIA');
                    const btn = document.getElementById('btnInformeIA');
                    caja.classList.remove('hidden');
                    cont.innerHTML = '<div class="py-10 text-center text-purple-700 font-bold">🧠 Analizando evolución comercial, clientes dormidos y quiebres de inventario con Gemini...</div>';
                    btn.disabled = true;

                    try {
                        const res = await fetch('/admin/bi/informe-ia', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                anio: '${esc(anioFiltro)}',
                                lead_time: ${leadTimeDias},
                                cobertura: ${mesesCobertura}
                            })
                        });
                        const data = await res.json();
                        if (data.success) {
                            cont.innerHTML = data.html;
                        } else {
                            cont.innerHTML = '<p class="text-red-600 font-bold">❌ ' + (data.error || 'No se pudo generar el informe.') + '</p>';
                        }
                    } catch (e) {
                        cont.innerHTML = '<p class="text-red-600 font-bold">❌ Error de conexión generando el informe.</p>';
                    } finally {
                        btn.disabled = false;
                    }
                }

                cambiarVistaPeriodo('mensual', document.querySelector('#tabsPeriodo .tab-btn'));
            </script>
        </body>
        </html>`);
    } catch (error) {
        console.error('❌ Error en /admin/bi:', error);
        res.status(500).send('Error cargando el módulo BI & Pedidos IA.');
    }
});

// ==========================================
// 4. IMPORTAR INVENTARIO.CSV (QUICKBOOKS)
// ==========================================
router.post('/admin/bi/importar-inventario', recibirArchivoCSV('archivo_inventario'), async (req, res) => {
    try {
        if (req.errorCSV || !req.file) {
            req.session.alertaBI = { tipo: 'error', texto: req.errorCSV || 'Debes seleccionar un archivo INVENTARIO.csv.' };
            return res.redirect('/admin/bi');
        }

        const texto = decodificarBufferCSV(req.file.buffer);
        const { items, errores } = parsearInventarioCSV(texto);

        if (items.length === 0) {
            req.session.alertaBI = { tipo: 'error', texto: 'No se encontraron productos válidos en el CSV de inventario.' };
            return res.redirect('/admin/bi');
        }

        const skusPresentes = [];
        const ops = items.map(it => {
            skusPresentes.push(it.sku);
            return {
                updateOne: {
                    filter: { codigo: it.sku },
                    update: {
                        $set: {
                            stock_actual: it.stock_actual,
                            categoria: it.categoria,
                            nombre: it.nombre
                        },
                        $setOnInsert: {
                            codigo: it.sku,
                            precio: 0,
                            empaque: 'Unidad / Caso',
                            stock_seguridad: 10,
                            lead_time_dias: 45
                        }
                    },
                    upsert: true
                }
            };
        });

        await Producto.bulkWrite(ops, { ordered: false });

        let puestosEnCero = 0;
        if (req.body.marcar_ausentes_cero === '1' && skusPresentes.length > 0) {
            const resCero = await Producto.updateMany(
                { codigo: { $nin: skusPresentes }, stock_actual: { $ne: 0 } },
                { $set: { stock_actual: 0 } }
            );
            puestosEnCero = resCero.modifiedCount || 0;
        }

        req.session.alertaBI = {
            tipo: 'ok',
            texto: `Inventario sincronizado: ${items.length} SKUs actualizados desde QuickBooks${puestosEnCero ? ` y ${puestosEnCero} SKUs ausentes marcados en stock 0` : ''}${errores.length ? ` (${errores.length} filas omitidas)` : ''}.`
        };
        res.redirect('/admin/bi');
    } catch (error) {
        console.error('❌ Error importando inventario:', error);
        req.session.alertaBI = { tipo: 'error', texto: 'Error procesando INVENTARIO.csv: ' + error.message };
        res.redirect('/admin/bi');
    }
});

// ==========================================
// 5. IMPORTAR VENTAS.CSV (QUICKBOOKS) POR LOTES SIN DUPLICADOS
// ==========================================
router.post('/admin/bi/importar-ventas', recibirArchivoCSV('archivo_ventas'), async (req, res) => {
    try {
        if (req.errorCSV || !req.file) {
            req.session.alertaBI = { tipo: 'error', texto: req.errorCSV || 'Debes seleccionar un archivo de VENTAS.csv.' };
            return res.redirect('/admin/bi');
        }

        const texto = decodificarBufferCSV(req.file.buffer);
        const { transacciones, resumen, errores } = parsearVentasCSV(texto);

        if (transacciones.length === 0) {
            req.session.alertaBI = { tipo: 'error', texto: 'No se detectaron transacciones válidas en el archivo de ventas.' };
            return res.redirect('/admin/bi');
        }

        const tamanoLote = 1000;
        let nuevos = 0;
        let existentes = 0;

        for (let i = 0; i < transacciones.length; i += tamanoLote) {
            const lote = transacciones.slice(i, i + tamanoLote);
            const ops = lote.map(tx => ({
                updateOne: {
                    filter: { hash_unico: tx.hash_unico },
                    update: { $setOnInsert: tx },
                    upsert: true
                }
            }));
            const r = await VentaHistorica.bulkWrite(ops, { ordered: false });
            nuevos += r.upsertedCount || 0;
            existentes += r.matchedCount || 0;
        }

        req.session.alertaBI = {
            tipo: 'ok',
            texto: `Ventas QuickBooks procesadas: ${nuevos.toLocaleString('en-US')} líneas nuevas importadas (${existentes.toLocaleString('en-US')} ya existían). Ventas comerciales: ${fmtUSD(resumen.ventas_comerciales_netas)} | Retenciones/ISD separadas: ${fmtUSD(resumen.retenciones_isd)}${errores.length ? ` | ${errores.length} filas omitidas` : ''}.`
        };
        res.redirect('/admin/bi');
    } catch (error) {
        console.error('❌ Error importando ventas:', error);
        req.session.alertaBI = { tipo: 'error', texto: 'Error procesando VENTAS.csv: ' + error.message };
        res.redirect('/admin/bi');
    }
});

// ==========================================
// 6. EXPORTAR ORDEN DE COMPRA SUGERIDA A ALEMANIA (.CSV)
// ==========================================
router.get('/admin/bi/exportar-pedido', async (req, res) => {
    try {
        const anioFiltro = (req.query.anio || 'todos').trim();
        const leadTimeDias = Math.max(1, Number(req.query.lead_time || 45));
        const mesesCobertura = Math.max(0.5, Number(req.query.cobertura || 3));

        const datos = await construirDatosBI({ anioFiltro, leadTimeDias, mesesCobertura });
        const aPedir = datos.planLogistico.filas.filter(f => f.pedido_sugerido > 0 || f.estado === 'negativo');

        const encabezados = ['SKU', 'Descripcion', 'Categoria', 'Stock_Actual', 'Venta_Mensual', 'Meses_Cobertura', 'Facturacion_USD', 'Estado', 'Pedido_Sugerido_Uds'];
        const lineas = [encabezados.join(';')];

        for (const f of aPedir) {
            const nombreLimpio = `"${String(f.nombre || '').replace(/"/g, '""')}"`;
            const catLimpia = `"${String(f.categoria || '').replace(/"/g, '""')}"`;
            lineas.push([
                f.sku,
                nombreLimpio,
                catLimpia,
                f.stock_actual,
                f.venta_mensual.toFixed(2),
                f.meses_cobertura === null ? '0' : f.meses_cobertura.toFixed(2),
                f.facturacion_2026.toFixed(2),
                f.estado.toUpperCase(),
                f.pedido_sugerido
            ].join(';'));
        }

        const csvFinal = '\uFEFF' + lineas.join('\r\n');
        const fechaHoy = new Date().toISOString().slice(0, 10);

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="Pedido_Forestadent_Alemania_${fechaHoy}.csv"`);
        res.send(csvFinal);
    } catch (error) {
        console.error('❌ Error exportando pedido CSV:', error);
        res.status(500).send('Error exportando orden de compra.');
    }
});

// ==========================================
// 7. ANALISTA EJECUTIVO CON GEMINI (NÚMEROS REALES)
// ==========================================
router.post('/admin/bi/informe-ia', async (req, res) => {
    try {
        const anioFiltro = (req.body.anio || 'todos').trim();
        const leadTimeDias = Math.max(1, Number(req.body.lead_time || 45));
        const mesesCobertura = Math.max(0.5, Number(req.body.cobertura || 3));

        const datos = await construirDatosBI({ anioFiltro, leadTimeDias, mesesCobertura });
        if (datos.resumenComercial.total_registros === 0) {
            return res.json({ success: false, error: 'Primero sube tu archivo VENTAS.csv para generar el informe con datos reales.' });
        }

        const topCriticos = datos.planLogistico.filas
            .filter(f => f.estado === 'critico' || f.estado === 'negativo')
            .slice(0, 15)
            .map(f => `- ${f.sku} (${f.nombre}): Stock ${f.stock_actual}, Venta/mes ${f.venta_mensual}, Cobertura ${f.meses_cobertura}m, Facturación ${fmtUSD(f.facturacion_2026)}, Pedir ${f.pedido_sugerido} uds`)
            .join('\n');

        const resumenTrimestres = datos.series.trimestral
            .map(q => `- ${q.periodo}: ${fmtUSD(q.ventas)} (${q.facturas} facturas, ${q.clientes} clientes, var: ${q.variacion_pct === null ? 'N/A' : q.variacion_pct + '%'})`)
            .join('\n');

        const resumenMeses = datos.series.mensual
            .map(m => `- ${m.periodo}: ${fmtUSD(m.ventas)} (${m.clientes} clientes)`)
            .join('\n');

        const top5Cli = datos.topClientes.slice(0, 5)
            .map(c => `- ${c.cliente}: ${fmtUSD(c.ventas)} (${c.share_pct}%)`)
            .join('\n');

        const dormidosTxt = datos.clientesDormidos.slice(0, 8)
            .map(c => `- ${c.cliente}: ${fmtUSD(c.ventas)} histórico, ${c.dias_sin_compra} días sin compra`)
            .join('\n');

        const prompt = `
Eres el Director Financiero y de Operaciones (CFO/COO) de Forestadent Ecuador (representación oficial en Ecuador de Forestadent Alemania).
Redacta un Informe Ejecutivo realista, directo y accionable usando ÚNICAMENTE las cifras verificadas a continuación (prohibido inventar números).

DATOS COMERCIALES REALES:
- Ventas Comerciales Netas (sin retenciones/ISD): ${fmtUSD(datos.resumenComercial.ventas_comerciales)}
- Retenciones e ISD separadas (Other Charges): ${fmtUSD(datos.resumenComercial.retenciones_isd)}
- Total Neto QuickBooks: ${fmtUSD(datos.resumenComercial.total_neto_qb)}
- Facturas: ${datos.resumenComercial.total_facturas} | Ticket promedio: ${fmtUSD(datos.resumenComercial.ticket_promedio)} | Clientes únicos: ${datos.resumenComercial.clientes_unicos}

EVOLUCIÓN TRIMESTRAL:
${resumenTrimestres}

EVOLUCIÓN MENSUAL:
${resumenMeses}

TOP 5 CLIENTES:
${top5Cli}

PRINCIPALES CLIENTES DORMIDOS (+45 DÍAS SIN COMPRA):
${dormidosTxt || 'Ninguno relevante'}

ALERTAS LOGÍSTICAS (Lead Time ${leadTimeDias} días | Cobertura objetivo ${mesesCobertura} meses):
- SKUs Críticos: ${datos.planLogistico.resumen.criticos} | Stock Negativo: ${datos.planLogistico.resumen.negativos} | Por Reponer: ${datos.planLogistico.resumen.reponer} | Sin Rotación: ${datos.planLogistico.resumen.sin_rotacion}
- Total unidades sugeridas a pedir a Alemania: ${datos.planLogistico.resumen.unidades_a_pedir}

TOP SKUs URGENTES:
${topCriticos || 'Sin quiebres críticos'}

ESTRUCTURA DEL INFORME (en español, conciso y ejecutivo):
1. **Veredicto Ejecutivo** (3 líneas clave del estado del negocio).
2. **Evolución Comercial (Meses, Quarters y Semestres):** explica tendencias, picos y alertas de caída.
3. **Plan de Acción Comercial (Recuperación de Cartera):** qué hacer esta semana con clientes dormidos y cuentas universitarias/clínicas clave.
4. **Prioridades de Importación a Pforzheim (Alemania):** qué SKUs pedir hoy con urgencia, ajustes de kardex negativo y qué hacer con los SKUs sin rotación.
`.trim();

        const modelos = ['gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
        let textoIA = null;

        for (const modelo of modelos) {
            try {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${process.env.GEMINI_API_KEY}`;
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
                });
                const data = await response.json();
                if (!data.error && data.candidates?.[0]?.content?.parts?.[0]?.text) {
                    textoIA = data.candidates[0].content.parts[0].text.trim();
                    break;
                }
            } catch (e) {
                continue;
            }
        }

        if (!textoIA) {
            return res.json({ success: false, error: 'Gemini no respondió en este momento. Verifica GEMINI_API_KEY en Render.' });
        }

        const html = esc(textoIA)
            .replace(/\*\*(.*?)\*\*/g, '<strong class="text-slate-900">$1</strong>')
            .replace(/\n/g, '<br>');

        return res.json({ success: true, html });
    } catch (error) {
        console.error('❌ Error generando informe BI IA:', error);
        return res.json({ success: false, error: 'Error interno generando el informe.' });
    }
});

module.exports = router;