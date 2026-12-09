const express = require('express');
const router = express.Router();
const { Producto } = require('../modelos/BaseDatos');
const { htmlHead, menuNavegacion } = require('../vistas/Plantillas');
const {
    cloudinaryEstaConfigurado,
    manejarSubidaImagen,
    subirImagenCloudinary,
    eliminarImagenCloudinary
} = require('../utilidades/cloudinary');

function escHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

router.get('/admin/catalogo', async (req, res) => {
    try {
        const prod = await Producto.find().sort({ categoria: 1, nombre: 1 }).lean();
        const cloudActivo = cloudinaryEstaConfigurado();

        const conFoto = prod.filter(p => p.imagen_url && p.imagen_url.trim() !== '').length;
        const sinFoto = prod.length - conFoto;
        const categorias = [...new Set(prod.map(p => p.categoria || 'General'))].sort();
        const opcionesCat = categorias.map(c => `<option value="${escHtml(c.toLowerCase())}">📂 ${escHtml(c)}</option>`).join('');

        const filas = prod.map(p => {
            const imgUrl = p.imagen_url ? p.imagen_url : 'https://placehold.co/150x150/f1f5f9/94a3b8?text=Sin+Foto';

            const pJson = JSON.stringify({
                id: String(p._id),
                codigo: p.codigo || '',
                nombre: p.nombre || '',
                categoria: p.categoria || 'General',
                precio: Number(p.precio || 0),
                empaque: p.empaque || '',
                imagen_url: p.imagen_url || '',
                descripcion: p.descripcion || ''
            }).replace(/</g, '\\u003c').replace(/'/g, '&#39;');

            return `
            <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition fila-producto" data-sku="${escHtml((p.codigo || '').toLowerCase())}" data-nombre="${escHtml((p.nombre || '').toLowerCase())}" data-categoria="${escHtml((p.categoria || 'general').toLowerCase())}">
                <td class="px-4 py-3.5 w-16">
                    <img src="${escHtml(imgUrl)}" class="w-12 h-12 rounded-xl object-contain border border-slate-200 shadow-xs bg-white p-0.5" alt="Foto">
                </td>
                <td class="px-4 py-3.5">
                    <p class="font-extrabold text-slate-900 text-xs font-mono tracking-tight">${escHtml(p.codigo || 'S/C')}</p>
                    <p class="font-medium text-xs text-slate-600 mt-0.5 truncate max-w-xs" title="${escHtml(p.nombre || '')}">${escHtml(p.nombre || '')}</p>
                </td>
                <td class="px-4 py-3.5 whitespace-nowrap">
                    <span class="bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold px-2.5 py-1 rounded-full uppercase">${escHtml(p.categoria || 'General')}</span>
                </td>
                <td class="px-4 py-3.5 text-center whitespace-nowrap">
                    <p class="font-extrabold text-slate-900 text-sm">$${Number(p.precio || 0).toFixed(2)}</p>
                </td>
                <td class="px-4 py-3.5 text-center whitespace-nowrap">
                    <button type="button" onclick='abrirFichaProd(${pJson})' class="bg-white border border-slate-300 hover:bg-forestaDark hover:text-white hover:border-forestaDark text-slate-700 px-3.5 py-2 rounded-xl font-bold text-[11px] uppercase tracking-wide shadow-xs transition">✏️ Ficha y Media</button>
                </td>
            </tr>`;
        }).join('');

        const badgeCloud = cloudActivo
            ? '<span class="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold px-3 py-1.5 rounded-full">☁️ Cloudinary Conectado</span>'
            : '<span class="inline-flex items-center gap-1.5 bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold px-3 py-1.5 rounded-full">⏳ Cloudinary pendiente (agrega CLOUDINARY_URL en Render)</span>';

        res.send(`<!DOCTYPE html>
        <html lang="es">
        <head>
            <title>Catálogo & Media | Forestadent Ecuador</title>
            ${htmlHead}
        </head>
        <body class="bg-slate-100 min-h-screen">
            ${menuNavegacion}

            <div class="max-w-7xl mx-auto">
                <!-- Encabezado -->
                <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                    <div>
                        <span class="inline-block text-[10px] font-extrabold uppercase tracking-widest text-forestaGold bg-forestaDark px-3 py-1 rounded-full mb-2">Portafolio B2B</span>
                        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Gestor de Catálogo y Multimedia</h1>
                        <p class="text-xs text-slate-500 mt-0.5">Precios, presentaciones, fotos en Cloudinary y descripciones clínicas sincronizadas con la IA.</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        ${badgeCloud}
                        <span class="bg-white border border-slate-200 text-slate-700 text-[11px] font-bold px-3 py-1.5 rounded-full">📸 ${conFoto} con foto · ${sinFoto} sin foto</span>
                    </div>
                </div>

                <!-- Alta Rápida -->
                <div class="bg-white p-5 rounded-2xl shadow-xs border border-slate-200 mb-6 border-l-4 border-l-forestaGold">
                    <h2 class="text-xs font-extrabold uppercase tracking-wider mb-3.5 text-slate-700">➕ Alta Rápida de Nuevo SKU</h2>
                    <div class="grid grid-cols-1 md:grid-cols-5 gap-3">
                        <input type="text" id="nuevoCodigo" placeholder="SKU (Ej: 206-1010)" class="border border-slate-300 px-3.5 py-2.5 rounded-xl font-bold text-xs font-mono focus:border-forestaGold outline-none">
                        <input type="text" id="nuevoNombre" placeholder="Nombre Oficial del Producto" class="border border-slate-300 px-3.5 py-2.5 rounded-xl text-xs md:col-span-2 focus:border-forestaGold outline-none">
                        <input type="number" step="0.01" id="nuevoPrecio" placeholder="Precio USD" class="border border-slate-300 px-3.5 py-2.5 rounded-xl font-extrabold text-xs text-sky-800 focus:border-forestaGold outline-none">
                        <button type="button" onclick="crearProd()" id="btnCrear" class="bg-forestaDark hover:bg-slate-800 text-forestaGold font-extrabold uppercase tracking-wider rounded-xl px-4 py-2.5 text-[11px] shadow-xs transition">➕ Añadir SKU</button>
                    </div>
                </div>

                <!-- Tabla de Catálogo -->
                <div class="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
                    <div class="p-5 border-b border-slate-100 bg-slate-50/70">
                        <div class="flex flex-col md:flex-row gap-3">
                            <div class="flex-1 relative">
                                <span class="absolute inset-y-0 left-0 flex items-center pl-3.5 text-slate-400">🔍</span>
                                <input type="text" id="filtroBuscadorProd" onkeyup="filtrarCatalogo()" placeholder="Buscar producto por SKU o nombre..." class="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-forestaGold focus:border-forestaGold outline-none transition">
                            </div>
                            <select id="filtroCategoria" onchange="filtrarCatalogo()" class="border border-slate-300 rounded-xl py-2.5 px-3.5 text-xs font-bold text-slate-700 bg-white cursor-pointer outline-none w-full md:w-64">
                                <option value="todos">🗂️ Todas las Categorías (${prod.length})</option>
                                ${opcionesCat}
                            </select>
                        </div>
                    </div>

                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse">
                            <thead>
                                <tr class="bg-slate-50 border-b border-slate-200 text-slate-400 text-[10px] uppercase tracking-wider">
                                    <th class="px-4 py-3 font-bold">Foto</th>
                                    <th class="px-4 py-3 font-bold">SKU & Nombre</th>
                                    <th class="px-4 py-3 font-bold">Familia / Categoría</th>
                                    <th class="px-4 py-3 font-bold text-center">Precio Venta</th>
                                    <th class="px-4 py-3 font-bold text-center">Acción</th>
                                </tr>
                            </thead>
                            <tbody>${filas || '<tr><td colspan="5" class="p-10 text-center text-slate-400 text-sm">El catálogo está vacío</td></tr>'}</tbody>
                        </table>
                    </div>
                </div>
            </div>

            <!-- MODAL: FICHA DEL PRODUCTO -->
            <div id="modalProd" class="fixed inset-0 bg-slate-950/60 z-50 hidden flex items-center justify-center backdrop-blur-xs p-4">
                <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200">
                    <div class="bg-forestaDark px-6 py-4 flex justify-between items-center border-b-4 border-forestaGold">
                        <h3 class="text-base font-extrabold text-white uppercase tracking-wider">🗂️ Ficha de Producto y Multimedia</h3>
                        <button type="button" onclick="cerrarFichaProd()" class="text-slate-400 hover:text-white text-2xl font-bold leading-none">&times;</button>
                    </div>

                    <div class="p-6 grid grid-cols-1 md:grid-cols-2 gap-4 max-h-[75vh] overflow-y-auto">
                        <input type="hidden" id="prod_id">

                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">SKU</label>
                            <input type="text" id="prod_codigo" disabled class="w-full border border-slate-200 bg-slate-50 rounded-xl p-2.5 text-sm font-extrabold font-mono text-slate-500 cursor-not-allowed">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Categoría</label>
                            <input type="text" id="prod_categoria" placeholder="Ej: Arcos, Brackets, Tubos..." class="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-semibold focus:border-forestaGold outline-none">
                        </div>
                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">Nombre Comercial</label>
                            <input type="text" id="prod_nombre" class="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-semibold focus:border-forestaGold outline-none">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">💰 Precio USD</label>
                            <input type="number" step="0.01" id="prod_precio" class="w-full border border-sky-300 bg-sky-50/70 text-sky-900 rounded-xl p-2.5 text-base font-extrabold text-center focus:ring-1 focus:ring-sky-500 outline-none">
                        </div>
                        <div>
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">📦 Presentación / Empaque</label>
                            <input type="text" id="prod_empaque" placeholder="Ej: Caso x 20 brackets, Unidad..." class="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-medium focus:border-forestaGold outline-none">
                        </div>

                        <!-- Bloque Imagen Cloudinary -->
                        <div class="md:col-span-2 bg-amber-50/60 border border-amber-200 rounded-2xl p-4">
                            <div class="flex flex-col sm:flex-row items-center gap-4">
                                <img id="prod_preview_img" src="https://placehold.co/150x150/f1f5f9/94a3b8?text=Sin+Foto" alt="Vista previa" class="w-24 h-24 rounded-xl object-contain bg-white border border-amber-200 p-1 shadow-xs flex-shrink-0">
                                <div class="flex-1 w-full space-y-3">
                                    <div>
                                        <label class="block text-[11px] font-extrabold text-amber-950 uppercase mb-1">📤 Subir Foto desde tu Equipo (Cloudinary)</label>
                                        <input type="file" id="prod_imagen_file" accept="image/*" onchange="previsualizarArchivoProd(event)" class="w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-forestaDark file:text-white hover:file:bg-slate-800 cursor-pointer">
                                        <p class="text-[11px] text-slate-500 mt-1">
                                            ${cloudActivo ? 'Se subirá optimizada automáticamente a tu carpeta forestadent_productos.' : 'Al agregar CLOUDINARY_URL en Render se subirá automáticamente aquí. Mientras tanto puedes pegar un enlace abajo.'}
                                        </p>
                                    </div>
                                    <div>
                                        <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">O pegar URL de Imagen (Opcional)</label>
                                        <input type="text" id="prod_imagen" placeholder="https://res.cloudinary.com/..." class="w-full border border-amber-300 bg-white text-slate-700 rounded-xl px-3 py-2 text-xs focus:ring-1 focus:ring-forestaGold outline-none">
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div class="md:col-span-2">
                            <label class="block text-[11px] font-bold text-slate-600 uppercase mb-1">📄 Descripción Clínica (Para Catálogo Digital e IA)</label>
                            <textarea id="prod_descripcion" rows="4" class="w-full border border-slate-300 rounded-xl p-3 text-sm focus:border-forestaGold outline-none" placeholder="Características técnicas, composición, indicaciones..."></textarea>
                        </div>
                    </div>

                    <div class="bg-slate-50 px-6 py-4 border-t border-slate-200 flex justify-end gap-3">
                        <button type="button" onclick="cerrarFichaProd()" class="px-5 py-2.5 bg-white border border-slate-300 text-slate-700 rounded-xl text-xs font-bold uppercase hover:bg-slate-100 transition">Cancelar</button>
                        <button type="button" onclick="guardarCambiosProd()" id="btnGuardarProd" class="px-6 py-2.5 bg-forestaDark hover:bg-slate-800 text-forestaGold rounded-xl text-xs font-extrabold uppercase shadow-sm transition">💾 Sincronizar con IA</button>
                    </div>
                </div>
            </div>

            <script>
                function filtrarCatalogo() {
                    const busqueda = document.getElementById('filtroBuscadorProd').value.toLowerCase();
                    const categoria = document.getElementById('filtroCategoria').value;
                    document.querySelectorAll('.fila-producto').forEach(fila => {
                        const fSku = fila.getAttribute('data-sku') || '';
                        const fNombre = fila.getAttribute('data-nombre') || '';
                        const fCat = fila.getAttribute('data-categoria') || '';
                        const ok = (fSku.includes(busqueda) || fNombre.includes(busqueda)) && (categoria === 'todos' || fCat === categoria);
                        fila.style.display = ok ? '' : 'none';
                    });
                }

                async function crearProd() {
                    const codigo = document.getElementById('nuevoCodigo').value.trim();
                    const nombre = document.getElementById('nuevoNombre').value.trim();
                    const precio = Number(document.getElementById('nuevoPrecio').value);
                    if (!codigo || !nombre || !precio) return alert('Completa SKU, nombre y precio para el alta rápida.');

                    const btn = document.getElementById('btnCrear');
                    btn.disabled = true;
                    btn.innerText = '⏳ Creando...';
                    try {
                        const res = await fetch('/admin/catalogo/crear', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ codigo, nombre, precio })
                        });
                        const data = await res.json();
                        if (data.success) location.reload();
                        else { alert('Error creando el SKU'); btn.disabled = false; btn.innerText = '➕ Añadir SKU'; }
                    } catch (e) {
                        alert('Error de red');
                        btn.disabled = false;
                        btn.innerText = '➕ Añadir SKU';
                    }
                }

                function previsualizarArchivoProd(event) {
                    const archivo = event.target.files && event.target.files[0];
                    if (!archivo) return;
                    const reader = new FileReader();
                    reader.onload = function(e) {
                        document.getElementById('prod_preview_img').src = e.target.result;
                    };
                    reader.readAsDataURL(archivo);
                }

                function abrirFichaProd(prod) {
                    document.getElementById('prod_id').value = prod.id;
                    document.getElementById('prod_codigo').value = prod.codigo;
                    document.getElementById('prod_nombre').value = prod.nombre;
                    document.getElementById('prod_categoria').value = prod.categoria;
                    document.getElementById('prod_precio').value = prod.precio;
                    document.getElementById('prod_empaque').value = prod.empaque || '';
                    document.getElementById('prod_imagen').value = prod.imagen_url || '';
                    document.getElementById('prod_imagen_file').value = '';
                    document.getElementById('prod_preview_img').src = prod.imagen_url || 'https://placehold.co/150x150/f1f5f9/94a3b8?text=Sin+Foto';
                    document.getElementById('prod_descripcion').value = prod.descripcion || '';
                    document.getElementById('modalProd').classList.remove('hidden');
                }

                function cerrarFichaProd() {
                    document.getElementById('modalProd').classList.add('hidden');
                }

                async function guardarCambiosProd() {
                    const btn = document.getElementById('btnGuardarProd');
                    btn.disabled = true;
                    btn.innerText = '⏳ Subiendo y sincronizando...';

                    const formData = new FormData();
                    formData.append('id', document.getElementById('prod_id').value);
                    formData.append('nombre', document.getElementById('prod_nombre').value);
                    formData.append('categoria', document.getElementById('prod_categoria').value);
                    formData.append('precio', document.getElementById('prod_precio').value);
                    formData.append('empaque', document.getElementById('prod_empaque').value);
                    formData.append('imagen_url', document.getElementById('prod_imagen').value);
                    formData.append('descripcion', document.getElementById('prod_descripcion').value);

                    const fileInput = document.getElementById('prod_imagen_file');
                    if (fileInput.files && fileInput.files[0]) {
                        formData.append('imagen_file', fileInput.files[0]);
                    }

                    try {
                        const res = await fetch('/admin/catalogo/actualizar', {
                            method: 'POST',
                            body: formData
                        });
                        const result = await res.json();
                        if (result.success) {
                            if (result.aviso) alert('⚠️ ' + result.aviso);
                            else alert('✅ Producto actualizado e indexado');
                            location.reload();
                        } else {
                            alert('❌ ' + (result.error || 'Error al actualizar'));
                            btn.disabled = false;
                            btn.innerText = '💾 Sincronizar con IA';
                        }
                    } catch (e) {
                        alert('❌ Error de red');
                        btn.disabled = false;
                        btn.innerText = '💾 Sincronizar con IA';
                    }
                }
            </script>
        </body>
        </html>`);
    } catch (e) {
        console.error('❌ Error en /admin/catalogo:', e);
        res.status(500).send('Error en catálogo');
    }
});

router.post('/admin/catalogo/actualizar', manejarSubidaImagen('imagen_file'), async (req, res) => {
    try {
        if (req.errorSubida) {
            return res.json({ success: false, error: req.errorSubida });
        }

        const prod = await Producto.findById(req.body.id);
        if (!prod) {
            return res.json({ success: false, error: 'Producto no encontrado.' });
        }

        let nuevaImagenUrl = (req.body.imagen_url || '').trim();
        let nuevoPublicId = prod.imagen_public_id || '';
        let aviso = '';

        if (req.file && req.file.buffer) {
            if (cloudinaryEstaConfigurado()) {
                const subida = await subirImagenCloudinary(req.file.buffer, 'forestadent_productos');
                if (prod.imagen_public_id && prod.imagen_public_id !== subida.public_id) {
                    await eliminarImagenCloudinary(prod.imagen_public_id);
                }
                nuevaImagenUrl = subida.url;
                nuevoPublicId = subida.public_id;
            } else {
                aviso = 'Los textos y el precio sí se guardaron, pero todavía falta agregar CLOUDINARY_URL en Render para subir archivos de foto.';
            }
        }

        prod.nombre = (req.body.nombre || prod.nombre).trim();
        prod.categoria = (req.body.categoria || 'General').trim();
        prod.precio = Number(req.body.precio || 0);
        if (typeof req.body.empaque === 'string') {
            prod.empaque = req.body.empaque.trim();
        }
        prod.imagen_url = nuevaImagenUrl;
        prod.imagen_public_id = nuevoPublicId;
        prod.descripcion = (req.body.descripcion || '').trim();

        await prod.save();
        res.json({ success: true, aviso });
    } catch (e) {
        console.error('❌ Error actualizando producto:', e);
        res.json({ success: false, error: 'Error subiendo imagen o guardando cambios.' });
    }
});

router.post('/admin/catalogo/crear', async (req, res) => {
    try {
        await new Producto({
            codigo: req.body.codigo,
            nombre: req.body.nombre,
            precio: req.body.precio,
            categoria: 'General',
            stock_actual: 10,
            stock_seguridad: 5,
            lead_time_dias: 30
        }).save();
        res.json({ success: true });
    } catch (e) { res.json({ success: false }); }
});

module.exports = router;