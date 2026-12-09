const express = require('express');
const router = express.Router();
const { Usuario, Campana, Ticket } = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

router.get('/admin/broadcast', async (req, res) => {
    try {
        const [clientes, historialCampanas, tickets] = await Promise.all([
            Usuario.find().sort({ nombre_whatsapp: 1 }).lean(),
            Campana.find().sort({ fecha_envio: -1 }).lean(),
            Ticket.find().sort({ fecha_emision: -1 }).lean()
        ]);

        const listaCheckboxes = clientes.map(c => `
            <label class="flex items-center gap-3 px-3 py-2.5 hover:bg-slate-50 rounded-xl cursor-pointer transition">
                <input type="checkbox" value="${esc(c.telefono)}" class="checkbox-manual w-4 h-4 accent-emerald-600 rounded">
                <span class="text-xs font-bold text-slate-800">${esc(c.nombre_whatsapp || 'Sin nombre')} <span class="text-slate-400 font-mono font-normal ml-1">(+${esc(c.telefono)})</span></span>
            </label>
        `).join('');

        const filasHistorial = historialCampanas.map(camp => {
            const fechaEvt = camp.fecha_evento ? new Date(camp.fecha_evento).toLocaleString('es-EC') : 'Sin fecha';
            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50 transition">
                <td class="px-4 py-3.5 text-xs font-medium text-slate-500 whitespace-nowrap">${esc(fechaEvt)}</td>
                <td class="px-4 py-3.5 text-xs font-bold text-slate-900">${esc(camp.nombre_campana)}</td>
                <td class="px-4 py-3.5 text-center text-xs font-extrabold text-slate-800">${camp.metricas_enviados || 0}</td>
                <td class="px-4 py-3.5 text-center text-xs font-extrabold text-sky-700">${camp.metricas_info || 0}</td>
                <td class="px-4 py-3.5 text-center text-xs font-extrabold text-amber-600">${camp.metricas_reservas || 0}</td>
                <td class="px-4 py-3.5 text-center text-xs font-extrabold text-emerald-700">${camp.metricas_pagos || 0}</td>
            </tr>`;
        }).join('');

        const filasAsistencia = tickets.map(t => {
            const estado = t.asistencia_confirmada
                ? '<span class="text-emerald-700 font-bold bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full text-[11px]">🟢 Asistió</span>'
                : '<span class="text-red-700 font-bold bg-red-50 border border-red-200 px-3 py-1 rounded-full text-[11px]">🔴 Pendiente</span>';
            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50 transition">
                <td class="px-4 py-3.5 text-xs font-medium text-slate-500 whitespace-nowrap">${new Date(t.fecha_emision).toLocaleDateString('es-EC')}</td>
                <td class="px-4 py-3.5 text-xs font-bold text-slate-900">${esc(t.nombre_cliente)}</td>
                <td class="px-4 py-3.5 text-xs font-semibold text-slate-700">${esc(t.nombre_evento)}</td>
                <td class="px-4 py-3.5 text-xs font-mono font-bold text-slate-500">${esc(t.id_unico)}</td>
                <td class="px-4 py-3.5 text-center">${estado}</td>
            </tr>`;
        }).join('');

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Campañas & Eventos VIP | Forestadent</title>
            ${htmlHead}
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}
            <div class="max-w-7xl mx-auto">
                <!-- Encabezado -->
                <div class="mb-6">
                    <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Marketing & Eventos</span>
                    <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Campañas Broadcast & Eventos VIP</h1>
                    <p class="text-xs text-slate-500 mt-0.5">Envíos segmentados por WhatsApp, embudo de conversión y control de asistencia con QR.</p>
                </div>

                <!-- Constructor de Campaña -->
                <div class="bg-white p-6 md:p-7 rounded-2xl shadow-xs border border-slate-200 mb-6">
                    <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                        <!-- Formulario -->
                        <div class="lg:col-span-7 space-y-4">
                            <div>
                                <label class="block text-[11px] font-extrabold text-slate-600 uppercase tracking-wider mb-1.5">1. Público Objetivo</label>
                                <select id="tipoFiltro" onchange="mostrarOpcionFiltro()" class="w-full border border-slate-300 bg-white px-3.5 py-2.5 rounded-xl text-xs font-bold text-slate-800 outline-none focus:border-forestaGold">
                                    <option value="todos">🌍 Todos los doctores (${clientes.length})</option>
                                    <option value="establecimiento">🏥 Por tipo de establecimiento</option>
                                    <option value="etiqueta">🏷️ Por etiqueta CRM</option>
                                    <option value="manual">🎯 Selección manual</option>
                                </select>
                            </div>

                            <div id="cajaValorEstablecimiento" class="hidden">
                                <select id="valorEstablecimiento" class="w-full border border-slate-300 bg-slate-50 px-3.5 py-2.5 rounded-xl text-xs font-bold">
                                    <option value="consultorio">Consultorio</option>
                                    <option value="clínica">Clínica</option>
                                    <option value="universidad">Universidad / Posgrado</option>
                                </select>
                            </div>
                            <div id="cajaValorEtiqueta" class="hidden">
                                <input type="text" id="valorEtiqueta" placeholder="Ej: VIP, Autoligado..." class="w-full border border-slate-300 px-3.5 py-2.5 rounded-xl text-xs font-medium outline-none focus:border-forestaGold">
                            </div>
                            <div id="cajaValorManual" class="hidden">
                                <div class="border border-slate-200 rounded-xl p-2 max-h-56 overflow-y-auto bg-slate-50/50">${listaCheckboxes || '<p class="text-xs text-slate-400 p-3">Sin clientes en CRM.</p>'}</div>
                            </div>

                            <div class="pt-2 border-t border-slate-100">
                                <label class="block text-[11px] font-extrabold text-slate-600 uppercase tracking-wider mb-2">2. Detalles de la Campaña / Evento</label>
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                                    <input type="text" id="nombreCampana" placeholder="Nombre interno de la campaña" class="w-full border border-slate-300 px-3.5 py-2.5 rounded-xl text-xs font-bold outline-none focus:border-forestaGold">
                                    <input type="datetime-local" id="fechaEventoCampana" class="w-full border border-slate-300 px-3.5 py-2.5 rounded-xl text-xs font-semibold outline-none focus:border-forestaGold">
                                </div>
                                <input type="text" id="linkCampana" placeholder="🔗 Enlace PDF o brochure (opcional)" class="w-full border border-slate-300 px-3.5 py-2.5 rounded-xl text-xs mb-3 outline-none focus:border-forestaGold">
                                <textarea id="bancoCampana" rows="2" placeholder="🏦 Datos bancarios para inscripción (opcional)" class="w-full border border-slate-300 px-3.5 py-2.5 rounded-xl text-xs outline-none focus:border-forestaGold"></textarea>
                            </div>

                            <div class="pt-2 border-t border-slate-100">
                                <label class="block text-[11px] font-extrabold text-slate-600 uppercase tracking-wider mb-1.5">3. Mensaje de WhatsApp (usa {{nombre}} para personalizar)</label>
                                <textarea id="mensajeCampana" rows="5" placeholder="Escribe tu mensaje promocional o invitación..." class="w-full border border-slate-300 p-3.5 rounded-xl text-xs leading-relaxed outline-none focus:border-forestaGold"></textarea>
                            </div>

                            <button onclick="disparar()" id="btnEnviar" class="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs uppercase tracking-widest py-3.5 rounded-xl shadow-md transition">
                                🚀 Lanzar Campaña por WhatsApp
                            </button>
                            <p id="textoCarga" class="text-emerald-700 text-xs font-extrabold text-center hidden">⏳ Enviando campaña... por favor no cierres esta ventana.</p>
                        </div>

                        <!-- Vista Previa estilo WhatsApp -->
                        <div class="lg:col-span-5">
                            <p class="text-[11px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">Vista previa en WhatsApp</p>
                            <div class="rounded-2xl overflow-hidden border border-slate-200 shadow-sm">
                                <div class="bg-[#075E54] text-white px-4 py-3 flex items-center gap-3">
                                    <div class="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center text-xs font-extrabold">FD</div>
                                    <div>
                                        <p class="text-xs font-bold leading-tight">Forestadent Ecuador</p>
                                        <p class="text-[10px] text-emerald-200">Cuenta de empresa</p>
                                    </div>
                                </div>
                                <div class="bg-[#EFEAE2] p-5 min-h-[260px] flex flex-col justify-center">
                                    <div class="bg-white rounded-2xl rounded-tl-xs p-4 shadow-xs text-xs text-slate-800 leading-relaxed space-y-2 max-w-[92%]">
                                        <p class="font-bold">🦷 ¡Hola Dr. Ejemplo! ✨</p>
                                        <p id="vistaPrevia" class="whitespace-pre-wrap text-slate-700">[Aquí aparecerá el contenido de tu campaña]</p>
                                        <p class="italic text-slate-500 pt-1">👉 Para reservar, responde INFO.</p>
                                        <p class="text-[10px] text-slate-400 text-right">18:30 ✓✓</p>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Embudo de Campañas -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden mb-6">
                    <div class="px-6 py-4 border-b border-slate-100 bg-slate-50/70">
                        <h2 class="text-sm font-extrabold text-slate-900">📊 Embudo de Campañas Enviadas</h2>
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                    <th class="px-4 py-3 font-bold">Fecha Evento</th>
                                    <th class="px-4 py-3 font-bold">Campaña</th>
                                    <th class="px-4 py-3 font-bold text-center">Enviados</th>
                                    <th class="px-4 py-3 font-bold text-center">INFO</th>
                                    <th class="px-4 py-3 font-bold text-center">Reservas</th>
                                    <th class="px-4 py-3 font-bold text-center">Pagos</th>
                                </tr>
                            </thead>
                            <tbody>${filasHistorial || '<tr><td colspan="6" class="p-8 text-center text-xs text-slate-400">Aún no se han enviado campañas.</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>

                <!-- Asistencia y QR -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                    <div class="px-6 py-4 border-b border-slate-100 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <h2 class="text-sm font-extrabold text-slate-900">🎓 Control de Asistencia y Tickets QR</h2>
                        <button onclick="exportarTablaDiplomas()" class="bg-forestaDark hover:bg-slate-800 text-white font-bold py-2 px-4 rounded-xl text-xs transition shadow-xs">📥 Exportar Excel (.xlsx)</button>
                    </div>
                    <div class="overflow-x-auto">
                        <table id="tablaDiplomas" class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                    <th class="px-4 py-3 font-bold">Emisión</th>
                                    <th class="px-4 py-3 font-bold">Doctor</th>
                                    <th class="px-4 py-3 font-bold">Evento</th>
                                    <th class="px-4 py-3 font-bold">Ticket QR</th>
                                    <th class="px-4 py-3 font-bold text-center">Estado</th>
                                </tr>
                            </thead>
                            <tbody>${filasAsistencia || '<tr><td colspan="5" class="p-8 text-center text-xs text-slate-400">Sin tickets emitidos todavía.</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <script>
                document.getElementById('mensajeCampana').addEventListener('input', function(e) {
                    const div = document.createElement('div');
                    div.textContent = e.target.value || '[Aquí aparecerá el contenido de tu campaña]';
                    let t = div.innerHTML;
                    t = t.replace(/\\*(.*?)\\*/g, '<strong>$1</strong>');
                    t = t.replace(/_(.*?)_/g, '<em>$1</em>');
                    document.getElementById('vistaPrevia').innerHTML = t;
                });

                function mostrarOpcionFiltro() {
                    const f = document.getElementById('tipoFiltro').value;
                    ['Establecimiento', 'Etiqueta', 'Manual'].forEach(id => document.getElementById('cajaValor' + id).classList.add('hidden'));
                    if (f !== 'todos') document.getElementById('cajaValor' + f.charAt(0).toUpperCase() + f.slice(1)).classList.remove('hidden');
                }

                async function disparar() {
                    const nombre = document.getElementById('nombreCampana').value;
                    const fecha_evento = document.getElementById('fechaEventoCampana').value;
                    const enlace = document.getElementById('linkCampana').value;
                    const banco = document.getElementById('bancoCampana').value;
                    const mensaje = document.getElementById('mensajeCampana').value;
                    const filtro = document.getElementById('tipoFiltro').value;
                    let valorFiltro = '';
                    let telefonosManuales = [];

                    if (filtro === 'establecimiento') valorFiltro = document.getElementById('valorEstablecimiento').value;
                    if (filtro === 'etiqueta') valorFiltro = document.getElementById('valorEtiqueta').value;
                    if (filtro === 'manual') {
                        document.querySelectorAll('.checkbox-manual:checked').forEach(cb => telefonosManuales.push(cb.value));
                        if (telefonosManuales.length === 0) return alert('Selecciona al menos un destinatario.');
                    }
                    if (!nombre.trim() || !mensaje.trim()) return alert('Completa el nombre de la campaña y el mensaje.');
                    if (!confirm('¿Lanzar campaña ahora?')) return;

                    document.getElementById('btnEnviar').classList.add('hidden');
                    document.getElementById('textoCarga').classList.remove('hidden');

                    try {
                        const res = await fetch('/admin/broadcast/enviar', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ nombre, fecha_evento, enlace, banco, mensaje, filtro, valorFiltro, telefonosManuales })
                        });
                        const result = await res.json();
                        if (result.success) { alert('✅ Campaña enviada con éxito'); window.location.reload(); }
                        else { alert('❌ ERROR:\\n' + result.error_meta); window.location.reload(); }
                    } catch (e) {
                        alert('Error de red');
                        window.location.reload();
                    }
                }

                function exportarTablaDiplomas() {
                    const wb = XLSX.utils.table_to_book(document.getElementById('tablaDiplomas'));
                    XLSX.writeFile(wb, 'Asistencia_Forestadent.xlsx');
                }
            </script>
            <script src="https://cdn.jsdelivr.net/npm/xlsx/dist/xlsx.full.min.js"></script>
        </body>
        </html>`);
    } catch (e) { res.status(500).send('Error en Broadcast.'); }
});

router.post('/admin/broadcast/enviar', async (req, res) => {
    try {
        const { nombre, fecha_evento, enlace, banco, mensaje, filtro, valorFiltro, telefonosManuales } = req.body;
        let query = {};
        if (filtro === 'establecimiento') query = { tipo_establecimiento: valorFiltro };
        else if (filtro === 'etiqueta') query = { etiquetas: { $regex: valorFiltro, $options: 'i' } };
        else if (filtro === 'manual') query = { telefono: { $in: telefonosManuales } };

        const destinatarios = await Usuario.find(query);
        if (destinatarios.length === 0) return res.json({ success: false, error_meta: 'Nadie encontrado con ese filtro.' });

        const nuevaCampana = new Campana({
            nombre_campana: nombre,
            fecha_evento: fecha_evento ? new Date(fecha_evento) : null,
            mensaje_cuerpo: mensaje,
            enlace_pdf: enlace,
            datos_bancarios: banco,
            metricas_enviados: destinatarios.length
        });
        await nuevaCampana.save();

        const errores = [];
        for (const dest of destinatarios) {
            const saludo = `🦷 *¡Hola ${dest.nombre_whatsapp}!* ✨\n\n`;
            const pie = `\n\n👉 _Para reservar, responde INFO._`;
            const msjFinal = saludo + mensaje.replace(/{{nombre}}/gi, dest.nombre_whatsapp) + pie;
            await Usuario.findByIdAndUpdate(dest._id, {
                notas: (dest.notas || '') + `\n[📢 ${new Date().toLocaleDateString('es-EC')}]: ${nombre}`,
                ultima_campana: nuevaCampana._id
            });
            const metaRes = await fetch(`https://graph.facebook.com/v25.0/${process.env.PHONE_NUMBER_ID}/messages`, {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ messaging_product: 'whatsapp', to: dest.telefono, type: 'text', text: { body: msjFinal } })
            });
            const metaData = await metaRes.json();
            if (metaData.error) errores.push(`Bloqueado +${dest.telefono}`);
            await new Promise(r => setTimeout(r, 500));
        }

        if (errores.length > 0) res.json({ success: false, error_meta: errores[0] });
        else res.json({ success: true, intentos: destinatarios.length });
    } catch (e) { res.json({ success: false, error_meta: 'Error enviando campaña.' }); }
});

module.exports = router;