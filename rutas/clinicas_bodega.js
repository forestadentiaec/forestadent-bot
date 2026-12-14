const express = require('express');
const router = express.Router();
const InsumoClinica = require('../modelos/InsumoClinica');
const { Producto, Solicitud } = require('../modelos/BaseDatos');
const {
    normalizarTelefonoEC,
    verificarSesionClinica
} = require('../utilidades/auth_clinica');

function requerirActivoBodega(req, res, next) {
    if (req.esSoloLectura && !req.esModoSoporte) {
        req.session.alertaBodega = {
            tipo: 'error',
            texto: '🟡 Modo Solo Lectura: puedes revisar tu inventario y enviar pedidos de reposición a Forestadent, pero las ediciones de stock están pausadas.'
        };
        return res.redirect('/mi-clinica/bodega');
    }
    next();
}

// ==========================================
// 1. PANEL DE BODEGA INTERNA (/mi-clinica/bodega)
// ==========================================
router.get('/mi-clinica/bodega', verificarSesionClinica, async (req, res) => {
    try {
        const [insumos, catalogoForestadent] = await Promise.all([
            InsumoClinica.find({ clinica_id: req.clinica._id })
                .sort({ categoria: 1, nombre: 1 })
                .lean(),
            Producto.find({ stock_actual: { $gt: 0 } })
                .select('codigo nombre categoria')
                .sort({ categoria: 1, nombre: 1 })
                .limit(120)
                .lean()
        ]);

        const enAlerta = insumos.filter(i => Number(i.stock_actual) <= Number(i.stock_minimo));
        const totalUnidades = insumos.reduce((acc, i) => acc + Number(i.stock_actual || 0), 0);

        const alerta = req.session.alertaBodega || null;
        delete req.session.alertaBodega;

        res.render('clinica_bodega', {
            clinica: req.clinica,
            insumos,
            catalogoForestadent,
            enAlertaCount: enAlerta.length,
            totalUnidades,
            esSoloLectura: req.esSoloLectura && !req.esModoSoporte,
            alerta
        });
    } catch (error) {
        console.error('❌ Error cargando /mi-clinica/bodega:', error);
        res.redirect('/mi-clinica/panel');
    }
});

// ==========================================
// 2. CREAR INSUMO EN BODEGA INTERNA
// ==========================================
router.post('/mi-clinica/bodega/crear', verificarSesionClinica, requerirActivoBodega, async (req, res) => {
    try {
        const nombre = String(req.body.nombre || '').trim();
        if (!nombre) return res.redirect('/mi-clinica/bodega');

        await new InsumoClinica({
            clinica_id: req.clinica._id,
            codigo: String(req.body.codigo || '').trim(),
            nombre,
            categoria: String(req.body.categoria || 'Brackets').trim(),
            unidad: String(req.body.unidad || 'Caja').trim(),
            stock_actual: Math.max(0, Number(req.body.stock_actual || 0)),
            stock_minimo: Math.max(0, Number(req.body.stock_minimo || 2)),
            actualizado: new Date()
        }).save();

        req.session.alertaBodega = { tipo: 'ok', texto: `✅ "${nombre}" agregado a tu bodega interna.` };
    } catch (e) {
        req.session.alertaBodega = { tipo: 'error', texto: 'No se pudo guardar el insumo.' };
    }
    res.redirect('/mi-clinica/bodega');
});

// ==========================================
// 3. AJUSTE RÁPIDO (+1 / -1) Y ELIMINAR
// ==========================================
router.post('/mi-clinica/bodega/:id/ajustar', verificarSesionClinica, requerirActivoBodega, async (req, res) => {
    try {
        const delta = Number(req.body.delta || 0);
        const item = await InsumoClinica.findOne({ _id: req.params.id, clinica_id: req.clinica._id });
        if (item && delta !== 0) {
            item.stock_actual = Math.max(0, Number(item.stock_actual || 0) + delta);
            item.actualizado = new Date();
            await item.save();
        }
    } catch (e) {}
    res.redirect('/mi-clinica/bodega');
});

router.post('/mi-clinica/bodega/:id/eliminar', verificarSesionClinica, requerirActivoBodega, async (req, res) => {
    try {
        await InsumoClinica.findOneAndDelete({ _id: req.params.id, clinica_id: req.clinica._id });
        req.session.alertaBodega = { tipo: 'ok', texto: '✅ Insumo eliminado de tu bodega.' };
    } catch (e) {}
    res.redirect('/mi-clinica/bodega');
});

// ==========================================
// 4. REPOSICIÓN AUTOMÁTICA EN 1 CLIC A FORESTADENT
// ==========================================
router.post('/mi-clinica/bodega/pedir-reposicion', verificarSesionClinica, async (req, res) => {
    try {
        const insumos = await InsumoClinica.find({ clinica_id: req.clinica._id }).lean();
        const faltantes = insumos.filter(i => Number(i.stock_actual) <= Number(i.stock_minimo));

        if (!faltantes.length) {
            req.session.alertaBodega = { tipo: 'ok', texto: '✅ Todo tu inventario está por encima del mínimo. No hay reposiciones urgentes.' };
            return res.redirect('/mi-clinica/bodega');
        }

        const items = faltantes.map(f => {
            const sugerido = Math.max(1, (Number(f.stock_minimo || 2) * 2) - Number(f.stock_actual || 0));
            const etiqueta = `${f.codigo ? f.codigo + ' - ' : ''}${f.nombre} (${f.unidad})`;
            return { cantidad: sugerido, producto: etiqueta };
        });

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
            mensajeWa: `📦 *Pedido Automático de Reposición (Bodega ERP)*\n\n*Solicitante:* ${solicitante}\n*Ciudad:* ${req.clinica.ciudad || 'Ecuador'}\n\n*Insumos en alerta:*\n${resumenLineas}`
        };

        res.redirect('/mi-clinica/panel?tab=insumos');
    } catch (error) {
        console.error('❌ Error generando reposición:', error);
        req.session.alertaBodega = { tipo: 'error', texto: 'No se pudo generar el pedido de reposición.' };
        res.redirect('/mi-clinica/bodega');
    }
});

module.exports = router;