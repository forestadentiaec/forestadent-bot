const express = require('express');
const router = express.Router();
const { Usuario } = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');

function esc(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

router.get('/admin/clientes', async (req, res) => {
    try {
        const clRaw = await Usuario.find().sort({ ultima_interaccion: -1, fecha_registro: -1 }).lean();

        let countActivos = 0;
        let countEnfriandose = 0;
        let countRiesgo = 0;

        const filas = clRaw.map(c => {
            const nombre = c.nombre_whatsapp || 'Sin nombre';
            const telefono = c.telefono || '';
            const fechaRef = c.ultima_interaccion || c.fecha_registro;
            const diasInactivo = fechaRef ? Math.floor((Date.now() - new Date(fechaRef)) / (1000 * 60 * 60 * 24)) : 99;

            let semaforo = '';
            let estadoFiltro = '';
            if (diasInactivo <= 15) {
                countActivos++;
                semaforo = `<span class="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase">🟢 Activo</span>`;
                estadoFiltro = 'activo';
            } else if (diasInactivo <= 45) {
                countEnfriandose++;
                semaforo = `<span class="bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase">🟡 Enfriándose</span>`;
                estadoFiltro = 'enfriandose';
            } else {
                countRiesgo++;
                semaforo = `<span class="bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase">🔴 En Riesgo</span>`;
                estadoFiltro = 'riesgo';
            }

            let iconoLugar = '🏥';
            if (c.tipo_establecimiento === 'clínica' || c.tipo_establecimiento === 'clinica') iconoLugar = '🏢';
            else if (c.tipo_establecimiento === 'universidad') iconoLugar = '🎓';

            const etiquetaInstitucion = (c.institucion && c.institucion.trim() !== '')
                ? `<p class="text-[10px] text-slate-600 font-bold uppercase mt-1 truncate max-w-[170px] bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md inline-block">${esc(c.institucion)}</p>`
                : '';

            const cJson = JSON.stringify({
                id: String(c._id),
                nombre,
                telefono,
                ciudad: c.ciudad || 'Quito',
                direccion: c.direccion || '',
                especialidad: c.especialidad || 'Ortodoncia',
                tipo: c.tipo_establecimiento || 'consultorio',
                institucion: c.institucion || '',
                etiquetas: c.etiquetas || '',
                notas: c.notas || ''
            }).replace(/</g, '\\u003c').replace(/'/g, '&#39;');

            const telLimpio = telefono.replace(/\D/g, '');
            const btnWa = telLimpio
                ? `<a href="https://wa.me/${esc(telLimpio)}?text=${encodeURIComponent(`Hola ${nombre}, te saludamos desde Forestadent Ecuador.`)}" target="_blank" class="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-3 py-2 rounded-xl text-[11px] transition text-center">📲</a>`
                : '';

            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition fila-cliente" data-nombre="${esc(nombre.toLowerCase())}" data-estado="${estadoFiltro}">
                <td class="px-4 py-4">
                    <p class="font-bold text-slate-900 text-sm">${esc(nombre)}</p>
                    <p class="text-[11px] text-slate-500 font-mono mb-1.5">+${esc(telefono)}</p>
                    ${semaforo}
                </td>
                <td class="px-4 py-4 text-xs text-slate-600">
                    <p class="font-extrabold uppercase text-slate-800">${esc(c.ciudad || 'Quito')}</p>
                    <p class="truncate max-w-[170px] mt-1 text-slate-500">${esc(c.direccion || 'Sin dirección registrada')}</p>
                </td>
                <td class="px-4 py-4 text-xs text-slate-600">
                    <span class="font-bold text-sky-800 bg-sky-50 border border-sky-200 px-2.5 py-0.5 rounded-full inline-block mb-1.5 text-[11px]">${esc(c.especialidad || 'Ortodoncia')}</span><br>
                    <p class="capitalize text-slate-700 font-semibold inline-flex items-center gap-1">${iconoLugar} ${esc(c.tipo_establecimiento || 'Consultorio')}</p><br>
                    ${etiquetaInstitucion}
                </td>
                <td class="px-4 py-4">
                    <p class="text-xs text-slate-600 font-medium max-w-[210px] truncate"><span class="font-bold text-amber-700">🏷️</span> ${esc(c.etiquetas || 'Sin etiquetas')}</p>
                    <p class="text-[11px] text-slate-400 mt-1 max-w-[210px] truncate">📝 ${esc(c.notas || 'Sin notas')}</p>
                </td>
                <td class="px-4 py-4">
                    <div class="flex items-center justify-center gap-1.5">
                        <button onclick='abrirFicha(${cJson})' class="bg-forestaDark hover:bg-slate-800 text-white font-bold px-3.5 py-2 rounded-xl text-[11px] shadow-xs uppercase tracking-wider transition">📇 Ficha</button>
                        ${btnWa}
                    </div>
                </td>
            </tr>`;
        }).join('');

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>CRM Doctores B2B | Forestadent</title>
            ${htmlHead}
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}
            <div class="max-w-7xl mx-auto">
                <!-- Encabezado -->
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Cartera de Especialistas</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Base de Datos CRM Doctores</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Directorio médico, semáforos de retención y perfiles institucionales B2B.</p>
                    </div>
                </div>

                <!-- KPIs CRM -->
                <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                    <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
                        <p class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Total Doctores</p>
                        <p class="text-2xl font-extrabold text-slate-900 mt-1">${clRaw.length}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-emerald-200 shadow-xs">
                        <p class="text-[10px] font-bold text-emerald-600 uppercase tracking-wider">🟢 Activos (&le;15d)</p>
                        <p class="text-2xl font-extrabold text-emerald-700 mt-1">${countActivos}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-amber-200 shadow-xs">
                        <p class="text-[10px] font-bold text-amber-600 uppercase tracking-wider">🟡 Enfriándose (15-45d)</p>
                        <p class="text-2xl font-extrabold text-amber-700 mt-1">${countEnfriandose}</p>
                    </div>
                    <div class="bg-white p-4 rounded-2xl border border-red-200 shadow-xs">
                        <p class="text-[10px] font-bold text-red-600 uppercase tracking-wider">🔴 En Riesgo (+45d)</p>
                        <p class="text-2xl font-extrabold text-red-700 mt-1">${countRiesgo}</p>
                    </div>
                </div>

                <!-- Tabla CRM -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                    <div class="p-5 border-b border-slate-100 bg-slate-50/70">
                        <div class="flex flex-col md:flex-row gap-3">
                            <div class="flex-1 relative">
                                <span class="absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">🔍</span>
                                <input type="text" id="filtroBuscador" onkeyup="filtrarCRM()" placeholder="Buscar doctor por nombre..." class="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-forestaGold focus:border-forestaGold outline-none">
                            </div>
                            <select id="filtroEstado" onchange="filtrarCRM()" class="border border-slate-300 rounded-xl py-2.5 px-3.5 text-xs font-bold text-slate-700 bg-white cursor-pointer outline-none w-full md:w-64">
                                <option value="todos">🚦 Todos los Semáforos</option>
                                <option value="activo">🟢 Activos (Últimos 15 días)</option>
                                <option value="enfriandose">🟡 Enfriándose (15 - 45 días)</option>
                                <option value="riesgo">🔴 En Riesgo (+45 días)</option>
                            </select>
                        </div>
                    </div>

                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse" id="tablaCRM">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                    <th class="px-4 py-3 font-bold">Doctor & Estado</th>
                                    <th class="px-4 py-3 font-bold">Ubicación</th>
                                    <th class="px-4 py-3 font-bold">Perfil / Institución</th>
                                    <th class="px-4 py-3 font-bold">Segmentación</th>
                                    <th class="px-4 py-3 font-bold text-center">Gestión</th>
                                </tr>
                            </thead>
                            <tbody>${filas || '<tr><td colspan="5" class="p-10 text-center text-slate-400 text-sm">No hay clientes registrados</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <!-- MODAL: FICHA DEL CLIENTE -->
            <div id="modalFicha" class="fixed inset-0 bg-slate-950/60 z-50 hidden flex items-center justify-center backdrop-blur-xs p-4">
                <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200">
                    <div class="bg-forestaDark px-6 py-4 flex justify-between items-center border-b-4 border-forestaGold">
                        <h3 class="text-base font-extrabold text-white uppercase tracking-wider">📇 Ficha Corporativa del Cliente</h3>
                        <button onclick="cerrarFicha()" class="text-slate-400 hover:text-white text-2xl font-bold leading-none">&times;</button>
                    </div>

                    <div class="p-6 grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[75vh] overflow-y-auto">
                        <input type="hidden" id="ficha_id">

                        <div class="md:col-span-2 bg-slate-50 p-4 rounded-xl border border-slate-200 flex justify-between items-center">
                            <div>
                                <p class="text-[10px] font-bold text-slate-400 uppercase">Contacto Principal</p>
                                <p id="ficha_nombre" class="text-base font-extrabold text-slate-900"></p>
                            </div>
                            <div class="text-right">
                                <p class="text-[10px] font-bold text-slate-400 uppercase">WhatsApp</p>
                                <p id="ficha_telefono" class="text-sm font-bold text-sky-700 font-mono"></p>
                            </div>
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">📍 Ciudad</label>
                            <input type="text" id="ficha_ciudad" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-semibold focus:border-forestaGold outline-none">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">🗺️ Dirección Exacta</label>
                            <input type="text" id="ficha_direccion" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm focus:border-forestaGold outline-none">
                        </div>

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">🏢 Tipo de Establecimiento</label>
                            <select id="ficha_tipo" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-semibold bg-white cursor-pointer outline-none">
                                <option value="consultorio">Consultorio Privado</option>
                                <option value="clínica">Clínica Odontológica</option>
                                <option value="universidad">Universidad / Academia</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">🏛️ Nombre de Clínica / Universidad</label>
                            <input type="text" id="ficha_institucion" placeholder="Ej: Clínica Dental Quito / UCE" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm focus:border-forestaGold outline-none">
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">🦷 Especialidad</label>
                            <input type="text" id="ficha_especialidad" placeholder="Ej: Ortodoncia, Odontopediatría..." class="w-full border border-slate-300 rounded-xl p-2.5 text-sm focus:border-forestaGold outline-none">
                        </div>

                        <div class="md:col-span-2 border-t border-slate-200 pt-4 mt-1">
                            <label class="block text-[11px] font-extrabold text-amber-800 uppercase mb-1">🏷️ Etiquetas para Marketing (Ej: VIP, Autoligado)</label>
                            <input type="text" id="ficha_etiquetas" class="w-full border border-amber-300 bg-amber-50/70 text-amber-950 rounded-xl p-2.5 text-sm font-bold focus:ring-1 focus:ring-forestaGold outline-none">
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">📝 Historial y Notas Comerciales</label>
                            <textarea id="ficha_notas" rows="3" class="w-full border border-slate-300 rounded-xl p-3 text-sm focus:border-forestaGold outline-none" placeholder="Registra aquí acuerdos, preferencias o comentarios..."></textarea>
                        </div>
                    </div>

                    <div class="bg-slate-50 px-6 py-4 border-t border-slate-200 flex justify-end gap-3">
                        <button onclick="cerrarFicha()" class="px-5 py-2.5 bg-white border border-slate-300 text-slate-700 rounded-xl text-xs font-bold uppercase hover:bg-slate-100 transition">Cancelar</button>
                        <button onclick="guardarFicha()" id="btnGuardarCRM" class="px-6 py-2.5 bg-forestaDark hover:bg-slate-800 text-forestaGold rounded-xl text-xs font-extrabold uppercase shadow-sm transition">💾 Guardar Cambios</button>
                    </div>
                </div>
            </div>

            <script>
                function filtrarCRM() {
                    const busqueda = document.getElementById('filtroBuscador').value.toLowerCase();
                    const estado = document.getElementById('filtroEstado').value;
                    document.querySelectorAll('.fila-cliente').forEach(fila => {
                        const fNombre = fila.getAttribute('data-nombre') || '';
                        const fEstado = fila.getAttribute('data-estado') || '';
                        const ok = fNombre.includes(busqueda) && (estado === 'todos' || fEstado === estado);
                        fila.style.display = ok ? '' : 'none';
                    });
                }

                function abrirFicha(cliente) {
                    document.getElementById('ficha_id').value = cliente.id;
                    document.getElementById('ficha_nombre').innerText = cliente.nombre;
                    document.getElementById('ficha_telefono').innerText = '+' + cliente.telefono;
                    document.getElementById('ficha_ciudad').value = cliente.ciudad;
                    document.getElementById('ficha_direccion').value = cliente.direccion;
                    document.getElementById('ficha_especialidad').value = cliente.especialidad;
                    document.getElementById('ficha_tipo').value = cliente.tipo;
                    document.getElementById('ficha_institucion').value = cliente.institucion;
                    document.getElementById('ficha_etiquetas').value = cliente.etiquetas;
                    document.getElementById('ficha_notas').value = cliente.notas || '';
                    document.getElementById('modalFicha').classList.remove('hidden');
                }

                function cerrarFicha() {
                    document.getElementById('modalFicha').classList.add('hidden');
                }

                async function guardarFicha() {
                    const btn = document.getElementById('btnGuardarCRM');
                    btn.innerText = '⏳ Guardando...';
                    const data = {
                        id: document.getElementById('ficha_id').value,
                        ciudad: document.getElementById('ficha_ciudad').value,
                        direccion: document.getElementById('ficha_direccion').value,
                        especialidad: document.getElementById('ficha_especialidad').value,
                        tipo_establecimiento: document.getElementById('ficha_tipo').value,
                        institucion: document.getElementById('ficha_institucion').value,
                        etiquetas: document.getElementById('ficha_etiquetas').value,
                        notas: document.getElementById('ficha_notas').value
                    };
                    try {
                        const res = await fetch('/admin/clientes/actualizar', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(data)
                        });
                        const result = await res.json();
                        if (result.success) {
                            alert('✅ Ficha institucional actualizada correctamente');
                            location.reload();
                        } else {
                            alert('❌ Hubo un error al guardar');
                            btn.innerText = '💾 Guardar Cambios';
                        }
                    } catch (e) {
                        alert('❌ Error de conexión');
                        btn.innerText = '💾 Guardar Cambios';
                    }
                }
            </script>
        </body>
        </html>`);
    } catch (e) { res.status(500).send('Error en CRM'); }
});

router.post('/admin/clientes/actualizar', async (req, res) => {
    try {
        await Usuario.findByIdAndUpdate(req.body.id, req.body);
        res.json({ success: true });
    } catch (e) { res.json({ success: false }); }
});

module.exports = router;