const express = require('express');
const router = express.Router();
const QRCode = require('qrcode');
const { Usuario, Solicitud, Producto, Campana, Ticket } = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ==========================================
// 1. GENERADOR Y ESCÁNER QR
// ==========================================
router.get('/ticket/qr/:id', async (req, res) => {
    try {
        const urlAprobacion = `https://${req.get('host')}/escanear/${req.params.id}`;
        res.type('png');
        QRCode.toFileStream(res, urlAprobacion, { width: 400, margin: 2, color: { dark: '#0F172A', light: '#FFFFFF' } });
    } catch (e) { res.status(500).send('Error generando QR'); }
});

router.get('/escanear/:id', async (req, res) => {
    try {
        const ticket = await Ticket.findOne({ id_unico: req.params.id });
        if (!ticket) {
            return res.send(`<!DOCTYPE html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Ticket Inválido</title>${htmlHead}</head><body class="bg-slate-950 min-h-screen flex items-center justify-center p-4"><div class="bg-white rounded-3xl p-8 max-w-sm w-full text-center shadow-2xl border-t-8 border-red-600"><p class="text-4xl mb-3">❌</p><h1 class="text-lg font-extrabold text-red-700 uppercase">Ticket no encontrado o falso</h1><p class="text-xs text-slate-500 mt-2">Verifica el código QR con el equipo de Forestadent Ecuador.</p></div></body></html>`);
        }

        const estadoBloque = ticket.asistencia_confirmada
            ? `<div class="bg-red-50 border border-red-200 text-red-800 p-4 rounded-2xl text-center font-extrabold text-xs uppercase tracking-wide">⚠️ Este ticket ya fue utilizado</div>`
            : `<div class="bg-emerald-50 border border-emerald-200 text-emerald-800 p-4 rounded-2xl text-center font-extrabold text-xs uppercase tracking-wide mb-5">✅ Ticket válido para ingreso</div>
               <div class="space-y-3">
                   <input type="password" id="pinAcceso" placeholder="PIN Staff" class="w-full text-center text-xl font-extrabold tracking-widest border border-slate-300 rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-forestaGold">
                   <button onclick="marcar()" class="w-full bg-forestaDark hover:bg-slate-800 text-white py-3.5 rounded-xl font-extrabold text-xs uppercase tracking-widest shadow-lg transition">🎟️ Confirmar Asistencia</button>
               </div>`;

        res.send(`<!DOCTYPE html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Validación QR | Forestadent</title>${htmlHead}</head>
        <body class="bg-slate-950 min-h-screen flex items-center justify-center p-4">
            <div class="bg-white p-7 rounded-3xl max-w-sm w-full shadow-2xl border-t-8 border-forestaGold">
                <p class="text-center text-[10px] text-slate-400 uppercase font-extrabold tracking-widest">Forestadent Ecuador VIP</p>
                <h1 class="text-forestaGold text-2xl font-extrabold text-center font-mono mt-1 mb-3">${esc(ticket.id_unico)}</h1>
                <div class="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-center mb-5">
                    <p class="text-lg font-extrabold text-slate-900">${esc(ticket.nombre_cliente)}</p>
                    <p class="text-xs text-slate-500 mt-1">Evento: <strong class="text-slate-700">${esc(ticket.nombre_evento)}</strong></p>
                </div>
                ${estadoBloque}
            </div>
            <script>
                async function marcar() {
                    const pin = document.getElementById('pinAcceso').value;
                    const res = await fetch('/ticket/marcar', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id: '${esc(ticket.id_unico)}', pin })
                    });
                    const data = await res.json();
                    if (data.success) { alert('✅ Asistencia confirmada correctamente'); window.location.reload(); }
                    else { alert('❌ ' + data.error); }
                }
            </script>
        </body></html>`);
    } catch (e) { res.status(500).send('Error en escáner'); }
});

router.post('/ticket/marcar', async (req, res) => {
    try {
        if (req.body.pin !== '2026') return res.json({ success: false, error: 'PIN de seguridad incorrecto' });
        await Ticket.findOneAndUpdate({ id_unico: req.body.id }, { asistencia_confirmada: true, fecha_escaneo: Date.now() });
        res.json({ success: true });
    } catch (e) { res.json({ success: false, error: 'Error de servidor' }); }
});

router.post('/admin/pago/aprobar', async (req, res) => {
    try {
        const sol = await Solicitud.findByIdAndUpdate(req.body.id_solicitud, { estado_atencion: 'pago_aprobado' });
        if (!sol) return res.json({ success: false });
        const campanaReciente = await Campana.findOne().sort({ fecha_envio: -1 });
        const idCampana = req.body.id_campana || (campanaReciente ? campanaReciente._id : null);
        if (idCampana) {
            await Campana.findByIdAndUpdate(idCampana, { $inc: { metricas_pagos: 1 } });
            const camp = await Campana.findById(idCampana);
            const idTicket = 'FST-' + Math.random().toString(36).substring(2, 7).toUpperCase();
            await new Ticket({ id_unico: idTicket, telefono_cliente: sol.telefono_cliente, nombre_cliente: sol.nombre_cliente, nombre_evento: camp ? camp.nombre_campana : 'Evento VIP Forestadent' }).save();
            const urlQR = `https://${req.get('host')}/ticket/qr/${idTicket}`;
            await fetch(`https://graph.facebook.com/v25.0/${process.env.PHONE_NUMBER_ID}/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    to: sol.telefono_cliente,
                    type: 'image',
                    image: { link: urlQR, caption: `🎉 *¡Pago Aprobado, ${sol.nombre_cliente}!*\n\nAquí tienes tu Pase VIP Oficial (${idTicket}) para *${camp ? camp.nombre_campana : 'nuestro evento'}*.\n\nPresenta este código QR en la entrada.` }
                })
            });
        } else {
            await fetch(`https://graph.facebook.com/v25.0/${process.env.PHONE_NUMBER_ID}/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    to: sol.telefono_cliente,
                    type: 'text',
                    text: { body: `🎉 *¡Pago Aprobado, ${sol.nombre_cliente}!*\n\nHemos validado tu comprobante y procederemos con el despacho de inmediato.` }
                })
            });
        }
        res.json({ success: true });
    } catch (e) { res.json({ success: false }); }
});

// ==========================================
// 2. DASHBOARD EJECUTIVO
// ==========================================
router.get('/admin/dashboard', async (req, res) => {
    try {
        const [solicitudes, clientes, productos] = await Promise.all([
            Solicitud.find().sort({ fecha: -1 }).lean(),
            Usuario.find().lean(),
            Producto.find().lean()
        ]);

        const totalPedidos = solicitudes.filter(s => s.tipo_solicitud === 'pedido').length;
        const pedidosPendientes = solicitudes.filter(s => s.tipo_solicitud === 'pedido' && s.estado_atencion === 'pendiente').length;
        const totalCotizaciones = solicitudes.filter(s => s.tipo_solicitud === 'cotizacion').length;
        const cotizacionesPendientes = solicitudes.filter(s => s.tipo_solicitud === 'cotizacion' && (s.estado_atencion === 'pendiente' || s.estado_atencion === 'cotizado')).length;
        const pagosPorValidar = solicitudes.filter(s => s.tipo_solicitud === 'validacion_pago' && s.estado_atencion === 'pendiente').length;
        const totalContactos = solicitudes.filter(s => s.tipo_solicitud === 'contacto').length;
        const totalPagosVIP = solicitudes.filter(s => s.tipo_solicitud === 'validacion_pago').length;

        let optimos = 0, reponer = 0, criticos = 0;
        const productosCriticos = [];
        productos.forEach(p => {
            const actual = Number(p.stock_actual || 0);
            const seg = Number(p.stock_seguridad || 10);
            if (actual <= 0) { criticos++; productosCriticos.push(p); }
            else if (actual <= seg) { reponer++; productosCriticos.push(p); }
            else { optimos++; }
        });

        const filasCriticos = productosCriticos.slice(0, 6).map(p => {
            const actual = Number(p.stock_actual || 0);
            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50 transition">
                <td class="px-4 py-3 font-extrabold text-slate-900 text-xs font-mono">${esc(p.codigo || 'S/C')}</td>
                <td class="px-4 py-3 text-xs text-slate-600 truncate max-w-[200px]" title="${esc(p.nombre)}">${esc(p.nombre)}</td>
                <td class="px-4 py-3 text-center font-extrabold text-xs ${actual <= 0 ? 'text-red-600' : 'text-amber-600'}">${actual}</td>
                <td class="px-4 py-3 text-right">
                    <span class="${actual <= 0 ? 'bg-red-100 text-red-700 border-red-200' : 'bg-amber-100 text-amber-800 border-amber-200'} border text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase">
                        ${actual <= 0 ? 'Crítico' : 'Reponer'}
                    </span>
                </td>
            </tr>`;
        }).join('');

        const filasRecientes = solicitudes.slice(0, 6).map(s => `
            <tr class="border-b border-slate-100 hover:bg-slate-50 transition">
                <td class="px-4 py-3 text-[11px] text-slate-500 font-medium">${new Date(s.fecha).toLocaleDateString('es-EC')}</td>
                <td class="px-4 py-3 font-bold text-xs text-slate-900">${esc(s.nombre_cliente || 'Cliente')}</td>
                <td class="px-4 py-3">
                    <span class="bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full">${esc((s.tipo_solicitud || '').replace('_', ' '))}</span>
                </td>
                <td class="px-4 py-3 text-right text-[10px] font-extrabold uppercase text-slate-500">${esc((s.estado_atencion || '').replace('_', ' '))}</td>
            </tr>
        `).join('');

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Dashboard B2B | Forestadent Ecuador</title>
            ${htmlHead}
            <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}
            <div class="max-w-7xl mx-auto">
                <!-- Encabezado -->
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Resumen Ejecutivo</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Panel Operativo Forestadent B2B</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Monitoreo en tiempo real de pedidos, cotizaciones IA, doctores y stock crítico.</p>
                    </div>
                    <div class="flex flex-wrap gap-2">
                        <a href="/admin/bi" class="bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs transition">📈 Abrir BI & Pedidos Alemania</a>
                        <a href="/admin" class="bg-forestaDark hover:bg-slate-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-xs transition">📦 Ir a Bandeja de Pedidos</a>
                    </div>
                </div>

                <!-- KPIs -->
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                    <div class="bg-white p-5 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
                        <div class="flex items-center justify-between">
                            <p class="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Pedidos B2B</p>
                            <span class="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-sm">📦</span>
                        </div>
                        <p class="text-3xl font-extrabold text-slate-900 mt-2">${totalPedidos}</p>
                        <p class="text-xs font-bold text-amber-700 mt-3 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg w-fit">${pedidosPendientes} por despachar</p>
                    </div>

                    <div class="bg-white p-5 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
                        <div class="flex items-center justify-between">
                            <p class="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Cotizaciones IA</p>
                            <span class="w-8 h-8 rounded-xl bg-amber-50 flex items-center justify-center text-sm">🎯</span>
                        </div>
                        <p class="text-3xl font-extrabold text-slate-900 mt-2">${totalCotizaciones}</p>
                        <p class="text-xs font-bold text-amber-800 mt-3 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg w-fit">${cotizacionesPendientes} listas p/Cazador</p>
                    </div>

                    <div class="bg-white p-5 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
                        <div class="flex items-center justify-between">
                            <p class="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Doctores CRM</p>
                            <span class="w-8 h-8 rounded-xl bg-sky-50 flex items-center justify-center text-sm">👥</span>
                        </div>
                        <p class="text-3xl font-extrabold text-slate-900 mt-2">${clientes.length}</p>
                        <p class="text-xs font-bold text-sky-700 mt-3 bg-sky-50 border border-sky-200 px-2.5 py-1 rounded-lg w-fit">${pagosPorValidar} pagos en espera</p>
                    </div>

                    <div class="bg-white p-5 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
                        <div class="flex items-center justify-between">
                            <p class="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Alertas Logísticas</p>
                            <span class="w-8 h-8 rounded-xl bg-red-50 flex items-center justify-center text-sm">🚨</span>
                        </div>
                        <p class="text-3xl font-extrabold text-red-700 mt-2">${productosCriticos.length}</p>
                        <p class="text-xs font-bold text-red-700 mt-3 bg-red-50 border border-red-200 px-2.5 py-1 rounded-lg w-fit">${criticos} agotados · ${reponer} bajos</p>
                    </div>
                </div>

                <!-- Gráficos -->
                <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
                    <div class="bg-white p-6 rounded-2xl shadow-xs border border-slate-200 lg:col-span-2">
                        <h2 class="text-sm font-extrabold text-slate-900 mb-1">📈 Flujo Operativo Comercial</h2>
                        <p class="text-xs text-slate-500 mb-4">Volumen histórico de interacciones registradas por canal.</p>
                        <div class="relative h-64 w-full"><canvas id="chartVolumen"></canvas></div>
                    </div>
                    <div class="bg-white p-6 rounded-2xl shadow-xs border border-slate-200 flex flex-col justify-between">
                        <div>
                            <h2 class="text-sm font-extrabold text-slate-900 mb-1">📦 Salud del Inventario</h2>
                            <p class="text-xs text-slate-500 mb-4">Distribución sobre ${productos.length} SKUs registrados.</p>
                        </div>
                        <div class="relative h-48 w-full flex justify-center"><canvas id="chartInventario"></canvas></div>
                        <div class="w-full mt-4 pt-3 border-t border-slate-100 flex justify-around text-xs font-bold">
                            <span class="text-emerald-600">● Óptimo (${optimos})</span>
                            <span class="text-amber-500">● Reponer (${reponer})</span>
                            <span class="text-red-600">● Crítico (${criticos})</span>
                        </div>
                    </div>
                </div>

                <!-- Tablas inferiores -->
                <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                        <div class="px-5 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/70">
                            <h3 class="text-sm font-extrabold text-slate-900">⚡ Actividad Reciente</h3>
                            <a href="/admin" class="text-xs font-bold text-sky-700 hover:underline">Ver todas →</a>
                        </div>
                        <div class="overflow-x-auto">
                            <table class="w-full text-left border-collapse">
                                <thead>
                                    <tr class="border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                        <th class="px-4 py-2.5 font-bold">Fecha</th>
                                        <th class="px-4 py-2.5 font-bold">Doctor</th>
                                        <th class="px-4 py-2.5 font-bold">Gestión</th>
                                        <th class="px-4 py-2.5 font-bold text-right">Estado</th>
                                    </tr>
                                </thead>
                                <tbody>${filasRecientes || '<tr><td colspan="4" class="p-6 text-center text-xs text-slate-400">Sin movimientos registrados</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>

                    <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                        <div class="px-5 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50/70">
                            <h3 class="text-sm font-extrabold text-slate-900">🚨 Tablero de Reposición</h3>
                            <a href="/admin/inventario" class="text-xs font-bold text-sky-700 hover:underline">Abrir Inventario IA →</a>
                        </div>
                        <div class="overflow-x-auto">
                            <table class="w-full text-left border-collapse">
                                <thead>
                                    <tr class="border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                        <th class="px-4 py-2.5 font-bold">SKU</th>
                                        <th class="px-4 py-2.5 font-bold">Producto</th>
                                        <th class="px-4 py-2.5 font-bold text-center">Actual</th>
                                        <th class="px-4 py-2.5 font-bold text-right">Alerta</th>
                                    </tr>
                                </thead>
                                <tbody>${filasCriticos || '<tr><td colspan="4" class="p-6 text-center text-xs text-emerald-600 font-bold">🟢 Inventario corporativo óptimo</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>

            <script>
                Chart.defaults.font.family = "'Inter', sans-serif";
                Chart.defaults.color = '#64748b';
                new Chart(document.getElementById('chartVolumen').getContext('2d'), {
                    type: 'bar',
                    data: {
                        labels: ['Pedidos', 'Cotizaciones', 'Pagos VIP', 'Consultas'],
                        datasets: [{
                            label: 'Interacciones',
                            data: [${totalPedidos}, ${totalCotizaciones}, ${totalPagosVIP}, ${totalContactos}],
                            backgroundColor: ['#0F172A', '#C5A059', '#0284C7', '#94A3B8'],
                            borderRadius: 8,
                            barThickness: 42
                        }]
                    },
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: { legend: { display: false } },
                        scales: {
                            y: { beginAtZero: true, grid: { borderDash: [4, 4], color: '#e2e8f0' }, border: { display: false } },
                            x: { grid: { display: false }, border: { display: false } }
                        }
                    }
                });
                new Chart(document.getElementById('chartInventario').getContext('2d'), {
                    type: 'doughnut',
                    data: {
                        labels: ['Óptimo', 'Por Reponer', 'Crítico'],
                        datasets: [{
                            data: [${optimos}, ${reponer}, ${criticos}],
                            backgroundColor: ['#10B981', '#F59E0B', '#EF4444'],
                            borderWidth: 2,
                            borderColor: '#ffffff'
                        }]
                    },
                    options: { responsive: true, maintainAspectRatio: false, cutout: '74%', plugins: { legend: { display: false } } }
                });
            </script>
        </body>
        </html>`);
    } catch (e) { res.status(500).send('Error cargando el Dashboard'); }
});

// ==========================================
// 3. PEDIDOS, PROFORMAS, FILTROS Y BOTÓN CAZADOR
// ==========================================
router.get('/proforma/:id', async (req, res) => {
    try {
        const s = await Solicitud.findById(req.params.id);
        if (!s) return res.status(404).send('Proforma no encontrada.');
        const f = new Date(s.fecha).toLocaleDateString('es-EC');
        const n = s._id.toString().slice(-6).toUpperCase();
        const t = esc((s.contenido_texto || '').replace(/[*_~]/g, ''));

        res.send(`<!DOCTYPE html><html lang="es"><head><title>Proforma DOC-${n}</title>${htmlHead}
        <style>@media print { .hide-on-print { display: none !important; } body { -webkit-print-color-adjust: exact; print-color-adjust: exact; background: white !important; padding: 0 !important; } }</style>
        </head><body class="bg-slate-100 p-6 md:p-10">
            <div id="pdf" class="bg-white p-8 md:p-12 rounded-2xl max-w-3xl mx-auto border-t-8 border-forestaGold shadow-lg">
                <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-slate-200 pb-6">
                    <div class="flex items-center gap-3.5">
                        <img src="/logo-forestadent-fondo-blanco.png" alt="Forestadent Ecuador" class="h-14 w-auto object-contain flex-shrink-0" onerror="this.style.display='none'">
                        <div class="border-l border-slate-200 pl-3.5">
                            <p class="text-lg font-extrabold tracking-[0.16em] text-slate-900 leading-none">FORESTADENT</p>
                            <p class="text-[10px] font-bold uppercase tracking-[0.2em] text-forestaGold mt-1">German Precision · Ecuador</p>
                        </div>
                    </div>
                    <div class="sm:text-right">
                        <h1 class="text-2xl font-extrabold uppercase text-slate-900">Proforma Oficial</h1>
                        <p class="text-sm font-extrabold text-forestaGold font-mono">DOC-${n}</p>
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-8 mt-6">
                    <div>
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Doctor / Clínica</p>
                        <p class="text-lg font-extrabold text-slate-900">${esc(s.nombre_cliente)}</p>
                        <p class="text-sm text-slate-500 font-mono">+${esc(s.telefono_cliente)}</p>
                    </div>
                    <div class="sm:text-right">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Fecha de Emisión</p>
                        <p class="font-bold text-slate-800">${f}</p>
                    </div>
                </div>
                <div class="bg-slate-50 p-6 md:p-8 rounded-2xl border border-slate-200">
                    <pre class="font-sans whitespace-pre-wrap font-medium text-sm text-slate-700 leading-relaxed">${t}</pre>
                </div>
                <div class="text-center mt-8 pt-6 border-t border-slate-200">
                    <p class="text-xs font-bold text-slate-400 uppercase tracking-wider">Forestadent B2B Ecuador • Documento Comercial Generado por IA</p>
                </div>
            </div>
            <div class="text-center mt-6 hide-on-print">
                <button onclick="window.print()" class="bg-forestaDark hover:bg-slate-800 text-white font-bold text-xs uppercase tracking-wider py-3.5 px-6 rounded-xl shadow-lg transition">🖨️ Imprimir / Guardar como PDF</button>
            </div>
        </body></html>`);
    } catch (e) { res.status(500).send('Error generando proforma'); }
});

router.get('/admin', async (req, res) => {
    try {
        const sol = await Solicitud.find().sort({ fecha: -1 }).lean();
        const pendientesCount = sol.filter(s => s.estado_atencion === 'pendiente' || s.estado_atencion === 'cotizado').length;

        const filas = sol.map(s => {
            const nombreCliente = s.nombre_cliente || 'Sin nombre';
            const telCliente = s.telefono_cliente || '';
            let btn = '';

            let textoFormateado = esc(s.contenido_texto || '');
            if (s.tipo_solicitud === 'pedido') {
                try {
                    const arrayProductos = JSON.parse(s.contenido_texto);
                    if (Array.isArray(arrayProductos)) {
                        textoFormateado = arrayProductos.map(p => `• <strong>${esc(p.cantidad)}x</strong> ${esc(p.producto)}`).join('<br>');
                    }
                } catch (e) {}
            }

            let detalleExtra = `<div class="text-xs text-slate-600 max-w-md whitespace-pre-wrap leading-relaxed">${textoFormateado}</div>`;
            if (s.tipo_solicitud === 'cotizacion') {
                detalleExtra += `<a href="/proforma/${s._id}" target="_blank" class="inline-flex items-center gap-1 mt-2 text-[11px] font-extrabold text-amber-700 hover:text-amber-900 hover:underline uppercase tracking-wide">📄 Abrir Proforma PDF →</a>`;
            }

            if (s.tipo_solicitud === 'cotizacion' && (s.estado_atencion === 'pendiente' || s.estado_atencion === 'cotizado')) {
                btn = `<button onclick="cazar('${s._id}')" class="bg-forestaGold hover:bg-amber-600 text-forestaDark hover:text-white text-[11px] font-extrabold px-3 py-2 rounded-xl shadow-xs mb-1.5 w-full transition uppercase tracking-wide">🎯 Cazador</button>
                       <button onclick="act('${s._id}', 'cerrado')" class="bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200 text-[11px] font-bold px-3 py-1.5 rounded-xl w-full transition uppercase tracking-wide">✔️ Cerrar</button>`;
            } else if (s.tipo_solicitud === 'pedido' && s.estado_atencion === 'pendiente') {
                btn = `<button onclick="despacharPedido('${s._id}')" class="bg-forestaDark hover:bg-slate-800 text-white text-[11px] font-extrabold px-3 py-2 rounded-xl shadow-xs w-full transition uppercase tracking-wide">📦 Despachar</button>`;
            } else if (s.tipo_solicitud === 'validacion_pago' && s.estado_atencion === 'pendiente') {
                btn = `<button onclick="aprobarPago('${s._id}')" class="bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-extrabold px-3 py-2 rounded-xl shadow-xs w-full transition uppercase tracking-wide">💳 Aprobar Pago</button>`;
            } else {
                btn = `<span class="text-[10px] text-slate-500 font-extrabold uppercase tracking-wide block text-center bg-slate-100 border border-slate-200 py-1.5 px-2.5 rounded-lg">✔️ ${esc((s.estado_atencion || '').replace('_', ' '))}</span>`;
            }

            let badgeTipo = `<span class="bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">💬 Contacto</span>`;
            if (s.tipo_solicitud === 'pedido') badgeTipo = `<span class="bg-slate-900 text-white text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">📦 Pedido</span>`;
            else if (s.tipo_solicitud === 'cotizacion') badgeTipo = `<span class="bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">📄 Cotización</span>`;
            else if (s.tipo_solicitud === 'validacion_pago') badgeTipo = `<span class="bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">💳 Pago</span>`;

            return `<tr class="border-b border-slate-100 hover:bg-slate-50/80 transition fila-solicitud" data-cliente="${esc(nombreCliente.toLowerCase())}" data-tipo="${esc(s.tipo_solicitud || '')}" data-estado="${esc(s.estado_atencion || '')}">
                <td class="px-4 py-4 text-xs font-semibold text-slate-500 whitespace-nowrap">${new Date(s.fecha).toLocaleDateString('es-EC')}</td>
                <td class="px-4 py-4">
                    <p class="font-bold text-slate-900 text-sm">${esc(nombreCliente)}</p>
                    <p class="text-[11px] text-slate-400 font-mono mt-0.5">+${esc(telCliente)}</p>
                </td>
                <td class="px-4 py-4 whitespace-nowrap">${badgeTipo}</td>
                <td class="px-4 py-4">${detalleExtra}</td>
                <td class="px-4 py-4"><div class="flex flex-col gap-1 w-36">${btn}</div></td>
            </tr>`;
        }).join('');

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Bandeja de Pedidos B2B | Forestadent</title>
            ${htmlHead}
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}
            <div class="max-w-7xl mx-auto">
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Operación Diaria</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Bandeja Central de Pedidos y Cotizaciones</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Gestión de despachos, validación de pagos QR y seguimiento Cazador por WhatsApp.</p>
                    </div>
                    <div class="flex items-center gap-2">
                        <span class="bg-white border border-slate-200 text-slate-700 text-xs font-bold px-4 py-2 rounded-xl shadow-xs">Total: ${sol.length}</span>
                        <span class="bg-amber-50 border border-amber-200 text-amber-800 text-xs font-extrabold px-4 py-2 rounded-xl shadow-xs">Pendientes: ${pendientesCount}</span>
                    </div>
                </div>

                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                    <div class="p-5 border-b border-slate-100 bg-slate-50/70">
                        <div class="flex flex-col md:flex-row gap-3">
                            <div class="flex-1 relative">
                                <span class="absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">🔍</span>
                                <input type="text" id="filtroBuscador" onkeyup="filtrarTabla()" placeholder="Buscar por doctor o clínica..." class="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-forestaGold focus:border-forestaGold outline-none">
                            </div>
                            <select id="filtroTipo" onchange="filtrarTabla()" class="border border-slate-300 rounded-xl py-2.5 px-3.5 text-xs font-bold text-slate-700 bg-white cursor-pointer outline-none">
                                <option value="todos">🗂️ Todos los Tipos</option>
                                <option value="pedido">📦 Solo Pedidos</option>
                                <option value="cotizacion">📄 Solo Cotizaciones</option>
                                <option value="validacion_pago">💳 Solo Pagos VIP</option>
                            </select>
                            <select id="filtroEstado" onchange="filtrarTabla()" class="border border-slate-300 rounded-xl py-2.5 px-3.5 text-xs font-bold text-slate-700 bg-white cursor-pointer outline-none">
                                <option value="todos">🚦 Todos los Estados</option>
                                <option value="pendiente">⏳ Pendientes de Acción</option>
                                <option value="despachado">🚚 Despachados</option>
                                <option value="pago_aprobado">✅ Pagos Aprobados</option>
                                <option value="cerrado">✔️ Cerrados / Archivo</option>
                            </select>
                        </div>
                    </div>

                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse" id="tablaSolicitudes">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                    <th class="px-4 py-3 font-bold">Fecha</th>
                                    <th class="px-4 py-3 font-bold">Cliente</th>
                                    <th class="px-4 py-3 font-bold">Tipo</th>
                                    <th class="px-4 py-3 font-bold">Detalle / Gestión</th>
                                    <th class="px-4 py-3 font-bold">Acción</th>
                                </tr>
                            </thead>
                            <tbody>${filas || '<tr><td colspan="5" class="p-10 text-center text-slate-400 text-sm">No hay registros en la bandeja</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <script>
                function filtrarTabla() {
                    const busqueda = document.getElementById('filtroBuscador').value.toLowerCase();
                    const tipo = document.getElementById('filtroTipo').value;
                    const estado = document.getElementById('filtroEstado').value;
                    document.querySelectorAll('.fila-solicitud').forEach(fila => {
                        const fCliente = fila.getAttribute('data-cliente') || '';
                        const fTipo = fila.getAttribute('data-tipo') || '';
                        const fEstado = fila.getAttribute('data-estado') || '';

                        const coincideBusqueda = fCliente.includes(busqueda);
                        const coincideTipo = tipo === 'todos' || fTipo === tipo;
                        let coincideEstado = false;
                        if (estado === 'todos') coincideEstado = true;
                        else if (estado === 'pendiente') coincideEstado = (fEstado === 'pendiente' || fEstado === 'cotizado');
                        else coincideEstado = (fEstado === estado);

                        fila.style.display = (coincideBusqueda && coincideTipo && coincideEstado) ? '' : 'none';
                    });
                }

                async function act(id, estado) {
                    await fetch('/admin/estado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, estado }) });
                    location.reload();
                }
                async function despacharPedido(id) {
                    if (!confirm('¿Confirmar empaque y notificar despacho?')) return;
                    await fetch('/admin/estado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, estado: 'despachado', notificar: true }) });
                    location.reload();
                }
                async function aprobarPago(id_solicitud) {
                    if (!confirm('¿Aprobar pago y enviar QR?')) return;
                    const r = await fetch('/admin/pago/aprobar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id_solicitud }) });
                    const d = await r.json();
                    if (d.success) { alert('✅ Aprobado'); location.reload(); } else alert('❌ Error');
                }
                async function cazar(id) {
                    if (!confirm('¿Disparar seguimiento por WhatsApp a este doctor?')) return;
                    try {
                        const res = await fetch('/admin/solicitud/cazar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
                        const data = await res.json();
                        if (data.success) { alert('✅ Enviado exitosamente'); location.reload(); } else { alert('❌ Error'); }
                    } catch (e) { alert('❌ Error'); }
                }
            </script>
        </body>
        </html>`);
    } catch (e) { res.status(500).send('Error en bandeja de pedidos'); }
});

router.post('/admin/estado', async (req, res) => {
    try {
        const sol = await Solicitud.findByIdAndUpdate(req.body.id, { estado_atencion: req.body.estado });
        if (req.body.notificar && sol) {
            await fetch(`https://graph.facebook.com/v25.0/${process.env.PHONE_NUMBER_ID}/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    to: sol.telefono_cliente,
                    type: 'text',
                    text: { body: `🚚 *¡Hola ${sol.nombre_cliente}!*\n\nTu pedido ya fue empacado y *está en ruta de despacho*. ¡Gracias por tu confianza!` }
                })
            });
        }
        res.json({ success: true });
    } catch (e) { res.json({ success: false }); }
});

router.post('/admin/solicitud/cazar', async (req, res) => {
    try {
        const sol = await Solicitud.findById(req.body.id);
        if (!sol) return res.json({ success: false });
        const linkPdf = `https://${req.get('host')}/proforma/${sol._id}`;
        const mensaje = `🦷 *Hola ${sol.nombre_cliente}*, le escribimos de Forestadent. ✨\n\n¿Pudo revisar la cotización que le enviamos recientemente?\n\n👉 Si desea proceder con el pedido, solo responda este mensaje con un *SÍ* y lo preparamos de inmediato.\n\n📄 Puede revisar su cotización aquí: \n${linkPdf}`;
        await fetch(`https://graph.facebook.com/v25.0/${process.env.PHONE_NUMBER_ID}/messages`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', to: sol.telefono_cliente, type: 'text', text: { body: mensaje } })
        });
        await Solicitud.findByIdAndUpdate(req.body.id, { estado_atencion: 'recordatorio_enviado' });
        res.json({ success: true });
    } catch (e) { res.json({ success: false }); }
});

module.exports = router;
