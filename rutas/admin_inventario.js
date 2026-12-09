const express = require('express');
const router = express.Router();
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { Producto } = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

router.get('/admin/inventario', async (req, res) => {
    try {
        const prod = await Producto.find().sort({ categoria: 1, nombre: 1 }).lean();

        let countOptimo = 0;
        let countReponer = 0;
        let countAgotado = 0;

        const filas = prod.map(p => {
            const stockActual = Number(p.stock_actual || 0);
            const stockSeguridad = Number(p.stock_seguridad || 10);
            const leadTime = Number(p.lead_time_dias || 30);
            const imgUrl = p.imagen_url ? p.imagen_url : 'https://placehold.co/80x80/f1f5f9/94a3b8?text=SKU';

            let badgeAlerta = '';
            let estiloFila = 'hover:bg-slate-50/80 border-b border-slate-100';
            let colorInput = 'text-sky-800 bg-slate-50 border-slate-200 focus:border-sky-500 focus:bg-white';
            let estadoFiltro = 'optimo';

            if (stockActual <= 0) {
                countAgotado++;
                badgeAlerta = `<span class="bg-red-100 text-red-700 border border-red-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">${stockActual < 0 ? '⚠️ Negativo' : '🚨 Agotado'}</span>`;
                estiloFila = 'bg-red-50/35 hover:bg-red-50/70 border-b border-red-100';
                colorInput = 'text-red-700 bg-white border-red-300 focus:border-red-600 focus:ring-1 focus:ring-red-500';
                estadoFiltro = 'agotado';
            } else if (stockActual <= stockSeguridad) {
                countReponer++;
                badgeAlerta = `<span class="bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">⚠️ Reponer</span>`;
                estiloFila = 'bg-amber-50/25 hover:bg-amber-50/60 border-b border-amber-100';
                colorInput = 'text-amber-800 bg-white border-amber-300 focus:border-amber-500 focus:ring-1 focus:ring-amber-500';
                estadoFiltro = 'reponer';
            } else {
                countOptimo++;
                badgeAlerta = `<span class="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">🟢 Óptimo</span>`;
            }

            return `
            <tr class="${estiloFila} transition fila-inventario" data-sku="${esc((p.codigo || '').toLowerCase())}" data-nombre="${esc((p.nombre || '').toLowerCase())}" data-estado="${estadoFiltro}">
                <td class="px-4 py-3.5">
                    <div class="flex items-center gap-3">
                        <img src="${esc(imgUrl)}" alt="Foto" class="w-10 h-10 rounded-xl object-contain border border-slate-200 bg-white p-0.5 flex-shrink-0">
                        <div class="min-w-0">
                            <p class="font-extrabold text-slate-900 text-xs font-mono tracking-tight">${esc(p.codigo || 'S/C')}</p>
                            <p class="font-medium text-xs text-slate-500 mt-0.5 truncate max-w-xs" title="${esc(p.nombre || '')}">${esc(p.nombre || '')}</p>
                        </div>
                    </div>
                </td>
                <td class="px-4 py-3.5 text-center">
                    <input type="number" id="st_${p._id}" value="${stockActual}" class="w-20 p-2 text-center rounded-xl font-extrabold text-xs border outline-none transition ${colorInput}">
                </td>
                <td class="px-4 py-3.5 text-center">
                    <input type="number" id="seg_${p._id}" value="${stockSeguridad}" class="w-16 p-2 text-center rounded-xl font-bold text-xs text-slate-700 border border-slate-200 bg-slate-50 focus:bg-white focus:border-forestaGold outline-none transition">
                </td>
                <td class="px-4 py-3.5 text-center">
                    <input type="number" id="lt_${p._id}" value="${leadTime}" class="w-16 p-2 text-center rounded-xl font-bold text-xs text-slate-600 border border-slate-200 bg-slate-50 focus:bg-white focus:border-forestaGold outline-none transition">
                </td>
                <td class="px-4 py-3.5 text-center whitespace-nowrap">${badgeAlerta}</td>
                <td class="px-4 py-3.5 text-center hide-on-print">
                    <button type="button" onclick="guardarInv('${p._id}', this)" class="bg-white border border-slate-300 hover:bg-forestaDark hover:text-white hover:border-forestaDark text-slate-700 px-3.5 py-2 rounded-xl font-bold text-[11px] uppercase tracking-wide shadow-xs transition w-full">💾 Guardar</button>
                </td>
            </tr>`;
        }).join('');

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Inventario e IA | Forestadent Ecuador</title>
            ${htmlHead}
            <style>
                @media print {
                    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; background-color: white !important; padding: 0 !important; }
                    body * { visibility: hidden; }
                    #pdfReporte, #pdfReporte * { visibility: visible; }
                    #pdfReporte { position: absolute; left: 0; top: 0; width: 100%; margin: 0; padding: 20px; border: none; box-shadow: none; }
                    .hide-on-print { display: none !important; }
                }
            </style>
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}

            <div class="max-w-7xl mx-auto">
                <!-- Encabezado -->
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 hide-on-print">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Logística Operativa</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Asistente Logístico & Control de Stock</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Ajuste rápido de existencias, mínimos de seguridad, días de tránsito y auditoría IA.</p>
                    </div>
                    <div class="flex flex-wrap gap-2.5">
                        <a href="/admin/bi" class="bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-4 py-2.5 rounded-xl font-bold text-xs shadow-xs transition">📈 Sincronizar CSV QuickBooks</a>
                        <button type="button" onclick="analizarIA()" id="btnIA" class="bg-sky-700 hover:bg-sky-800 text-white px-5 py-2.5 rounded-xl font-extrabold text-xs uppercase tracking-wider shadow-sm transition flex items-center gap-2">
                            <span>🧠</span><span>Generar Reporte IA</span>
                        </button>
                    </div>
                </div>

                <!-- KPIs de Salud de Inventario -->
                <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6 hide-on-print">
                    <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Total SKUs</p>
                        <p class="text-2xl font-extrabold text-slate-900 mt-1">${prod.length}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-emerald-200 shadow-xs">
                        <p class="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">🟢 Stock Óptimo</p>
                        <p class="text-2xl font-extrabold text-emerald-700 mt-1">${countOptimo}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-amber-200 shadow-xs">
                        <p class="text-[10px] font-bold text-amber-600 uppercase tracking-wider">⚠️ Por Reponer</p>
                        <p class="text-2xl font-extrabold text-amber-700 mt-1">${countReponer}</p>
                    </div>
                    <div class="bg-red-50/70 p-4 rounded-2xl border border-red-200 shadow-xs">
                        <p class="text-[10px] font-bold text-red-600 uppercase tracking-wider">🚨 Agotados / Neg.</p>
                        <p class="text-2xl font-extrabold text-red-700 mt-1">${countAgotado}</p>
                    </div>
                </div>

                <!-- Contenedor del Reporte IA -->
                <div id="cajaResultadoIA" class="hidden mb-6">
                    <div id="pdfReporte" class="p-6 md:p-8 bg-white border-2 border-sky-200 rounded-2xl shadow-md relative">
                        <div class="flex justify-between items-center border-b border-slate-100 pb-4 mb-5">
                            <div>
                                <h3 class="text-lg font-extrabold uppercase tracking-wide text-slate-900">📑 Reporte Ejecutivo de Abastecimiento (IA)</h3>
                                <p class="text-xs text-slate-500">Forestadent Ecuador · ${new Date().toLocaleDateString('es-EC')}</p>
                            </div>
                            <div class="flex gap-2 hide-on-print">
                                <button type="button" onclick="window.print()" class="bg-forestaDark hover:bg-slate-800 text-white font-bold text-xs px-4 py-2 rounded-xl transition">🖨️ Imprimir / PDF</button>
                                <button type="button" onclick="document.getElementById('cajaResultadoIA').classList.add('hidden')" class="bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs px-3 py-2 rounded-xl">✕</button>
                            </div>
                        </div>
                        <div id="textoReporte" class="text-sm text-slate-700 leading-relaxed"></div>
                        <p class="text-[10px] text-slate-400 mt-8 pt-4 border-t border-slate-100 text-center font-bold uppercase tracking-widest">
                            Generado por IA • Forestadent Ecuador • ${new Date().toLocaleDateString('es-EC')}
                        </p>
                    </div>
                </div>

                <!-- Tabla de Inventario -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden hide-on-print">
                    <div class="p-5 border-b border-slate-100 bg-slate-50/70">
                        <div class="flex flex-col md:flex-row gap-3">
                            <div class="flex-1 relative">
                                <span class="absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">🔍</span>
                                <input type="text" id="filtroBuscadorInv" onkeyup="filtrarInventario()" placeholder="Buscar por SKU o nombre del producto..." class="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-forestaGold focus:border-forestaGold outline-none transition">
                            </div>
                            <select id="filtroEstadoInv" onchange="filtrarInventario()" class="border border-slate-300 rounded-xl py-2.5 px-3.5 text-xs font-bold text-slate-700 bg-white cursor-pointer outline-none w-full md:w-64">
                                <option value="todos">🚦 Todos los Productos (${prod.length})</option>
                                <option value="agotado">🚨 Solo Agotados / Negativos (${countAgotado})</option>
                                <option value="reponer">⚠️ Por Reponer (${countReponer})</option>
                                <option value="optimo">🟢 Stock Óptimo (${countOptimo})</option>
                            </select>
                        </div>
                    </div>

                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                    <th class="px-4 py-3 font-bold">SKU & Nombre</th>
                                    <th class="px-4 py-3 font-bold text-center">Stock Actual</th>
                                    <th class="px-4 py-3 font-bold text-center">Mínimo (Seg)</th>
                                    <th class="px-4 py-3 font-bold text-center">Tránsito (Días)</th>
                                    <th class="px-4 py-3 font-bold text-center">Alerta Logística</th>
                                    <th class="px-4 py-3 font-bold text-center">Acción</th>
                                </tr>
                            </thead>
                            <tbody>${filas || '<tr><td colspan="6" class="p-10 text-center text-slate-400 text-sm">Catálogo vacío</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <script>
                function filtrarInventario() {
                    const busqueda = document.getElementById('filtroBuscadorInv').value.toLowerCase();
                    const estado = document.getElementById('filtroEstadoInv').value;
                    document.querySelectorAll('.fila-inventario').forEach(fila => {
                        const fSku = fila.getAttribute('data-sku') || '';
                        const fNombre = fila.getAttribute('data-nombre') || '';
                        const fEstado = fila.getAttribute('data-estado') || '';
                        const ok = (fSku.includes(busqueda) || fNombre.includes(busqueda)) && (estado === 'todos' || fEstado === estado);
                        fila.style.display = ok ? '' : 'none';
                    });
                }

                async function guardarInv(id, btn) {
                    const textoOriginal = btn.innerText;
                    btn.disabled = true;
                    btn.innerText = '⏳...';
                    try {
                        const res = await fetch('/admin/inventario/actualizar', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                id,
                                stock_actual: Number(document.getElementById('st_' + id).value),
                                stock_seguridad: Number(document.getElementById('seg_' + id).value),
                                lead_time_dias: Number(document.getElementById('lt_' + id).value)
                            })
                        });
                        const data = await res.json();
                        if (data.success) {
                            btn.innerText = '✅ OK';
                            btn.classList.add('bg-emerald-50', 'text-emerald-700', 'border-emerald-300');
                            setTimeout(() => location.reload(), 450);
                        } else {
                            alert('Error actualizando el stock');
                            btn.disabled = false;
                            btn.innerText = textoOriginal;
                        }
                    } catch (e) {
                        alert('Error de conexión');
                        btn.disabled = false;
                        btn.innerText = textoOriginal;
                    }
                }

                async function analizarIA() {
                    const caja = document.getElementById('cajaResultadoIA');
                    const texto = document.getElementById('textoReporte');
                    const btn = document.getElementById('btnIA');
                    caja.classList.remove('hidden');
                    btn.disabled = true;
                    texto.innerHTML = '<div class="text-center font-bold text-sky-700 my-10 flex flex-col items-center"><span class="text-3xl mb-3">🧠</span> Cruzando niveles de stock, mínimos y tiempos de tránsito con Inteligencia Artificial...</div>';
                    try {
                        const r = await fetch('/admin/inventario/analizar', { method: 'POST' });
                        const d = await r.json();
                        if (d.success) {
                            texto.innerHTML = d.analisis;
                        } else {
                            texto.innerHTML = '<div class="text-red-600 font-bold text-center">❌ Error generando el reporte. Revisa GEMINI_API_KEY en Render.</div>';
                        }
                    } catch (e) {
                        texto.innerHTML = '<div class="text-red-600 font-bold text-center">❌ Error de conexión al servidor de IA.</div>';
                    } finally {
                        btn.disabled = false;
                    }
                }
            </script>
        </body>
        </html>`);
    } catch (e) {
        console.error('❌ Error en /admin/inventario:', e);
        res.status(500).send('Error en inventario');
    }
});

router.post('/admin/inventario/actualizar', async (req, res) => {
    try {
        await Producto.findByIdAndUpdate(req.body.id, {
            stock_actual: Number(req.body.stock_actual),
            stock_seguridad: Number(req.body.stock_seguridad),
            lead_time_dias: Number(req.body.lead_time_dias)
        });
        res.json({ success: true });
    } catch (e) { res.json({ success: false }); }
});

router.post('/admin/inventario/analizar', async (req, res) => {
    try {
        const prod = await Producto.find().lean();
        const inv = prod.map(p => `SKU: ${p.codigo} | Nombre: ${p.nombre} | Stock: ${p.stock_actual} | Mínimo: ${p.stock_seguridad} | Tránsito: ${p.lead_time_dias}d`).join('\n');
        const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
        const prompt = `Eres el Gerente Logístico de Forestadent Ecuador. Analiza este inventario y genera un Reporte Ejecutivo de Abastecimiento corporativo claro, conciso y accionable (agrupando urgencias críticas, negativos y recomendaciones de reposición):\n\n${inv}`;
        let result = null;

        const modelos = [ 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-flash-latest' ];

        for (const m of modelos) {
            try {
                const model = genAI.getGenerativeModel({ model: m });
                result = await model.generateContent(prompt);
                if (result && result.response) break;
            } catch (e) {}
        }

        if (result) {
            const htmlFormat = esc(result.response.text())
                .replace(/\*\*(.*?)\*\*/g, '<strong class="text-slate-900">$1</strong>')
                .replace(/\n/g, '<br>');
            res.json({ success: true, analisis: htmlFormat });
        } else {
            res.json({ success: false });
        }
    } catch (e) { res.json({ success: false }); }
});

module.exports = router;