const crypto = require('crypto');

// ==========================================
// 1. PARSER NUMÉRICO (SOPORTA COMA DECIMAL Y MILES)
// ==========================================
function parsearNumeroQB(valor) {
    if (valor === null || valor === undefined) return NaN;
    let s = String(valor).trim();
    if (!s) return NaN;

    // Quitar símbolos de moneda o espacios si existieran
    s = s.replace(/\s+/g, '');

    if (s.includes(',') && s.includes('.')) {
        if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
            // Formato 1.234,56
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            // Formato 1,234.56
            s = s.replace(/,/g, '');
        }
    } else if (s.includes(',')) {
        // Formato 1234,56
        s = s.replace(',', '.');
    }

    const num = Number(s);
    return Number.isFinite(num) ? num : NaN;
}

// ==========================================
// 2. PARSER DE LÍNEA CSV CON SEPARADOR PUNTO Y COMA (;)
// ==========================================
function parsearLineaCSV(linea, separador = ';') {
    const resultado = [];
    let actual = '';
    let entreComillas = false;

    for (let i = 0; i < linea.length; i++) {
        const ch = linea[i];
        if (ch === '"') {
            if (entreComillas && linea[i + 1] === '"') {
                actual += '"';
                i++;
            } else {
                entreComillas = !entreComillas;
            }
        } else if (ch === separador && !entreComillas) {
            resultado.push(actual);
            actual = '';
        } else {
            actual += ch;
        }
    }
    resultado.push(actual);
    return resultado;
}

// ==========================================
// 3. EXTRACCIÓN DE SKU Y FECHA (DD/MM/YY o DD/MM/YYYY)
// ==========================================
function extraerSkuInventario(itemRaw) {
    const raw = String(itemRaw || '').trim();
    if (!raw) return '';
    const partes = raw.split(':');
    const ultimo = partes[partes.length - 1].trim();
    return ultimo.replace(/^-+/, '').trim();
}

function extraerCategoriaInventario(itemRaw) {
    const raw = String(itemRaw || '').trim();
    if (!raw) return 'General';
    if (raw.startsWith('INV.:')) {
        const partes = raw.split(':').filter(Boolean);
        return (partes[1] || 'General').trim();
    }
    const partes = raw.split(':');
    return (partes[0] || 'General').trim();
}

function extraerSkuVentas(label) {
    const s = String(label || '').trim();
    if (!s) return '';
    const antesParentesis = s.split('(')[0].trim();
    return antesParentesis.replace(/^-+/, '').trim();
}

function parsearFechaQB(fechaStr) {
    const s = String(fechaStr || '').trim();
    const match = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!match) return null;
    const dia = parseInt(match[1], 10);
    const mes = parseInt(match[2], 10) - 1;
    let anio = parseInt(match[3], 10);
    if (anio < 100) anio += 2000;
    const fecha = new Date(Date.UTC(anio, mes, dia, 12, 0, 0));
    return Number.isNaN(fecha.getTime()) ? null : fecha;
}

function calcularPeriodoMeta(fecha) {
    const anio = fecha.getUTCFullYear();
    const mesNum = fecha.getUTCMonth() + 1;
    const mesStr = String(mesNum).padStart(2, '0');
    const ym = `${anio}-${mesStr}`;
    const quarter = `Q${Math.floor((mesNum - 1) / 3) + 1}`;
    const semester = mesNum <= 6 ? 'S1' : 'S2';
    return { anio, mes: mesNum, ym, quarter, semester };
}

// ==========================================
// 4. PROCESADOR DE INVENTARIO.CSV
// ==========================================
function parsearInventarioCSV(contenidoTexto) {
    const limpio = String(contenidoTexto || '').replace(/^\uFEFF/, '');
    const lineas = limpio.split(/\r?\n/).filter(l => l.trim() !== '');
    if (lineas.length < 2) {
        return { items: [], errores: ['El archivo de inventario está vacío o no tiene filas.'] };
    }

    const sep = lineas[0].includes(';') ? ';' : ',';
    const items = [];
    const errores = [];

    for (let i = 1; i < lineas.length; i++) {
        const cols = parsearLineaCSV(lineas[i], sep);
        if (cols.length < 7) continue;

        const itemRaw = (cols[2] || '').trim();
        const descripcion = (cols[4] || '').trim();
        const qty = parsearNumeroQB(cols[6]);

        if (!itemRaw && !descripcion) continue;
        if (!Number.isFinite(qty)) {
            errores.push(`Fila ${i + 1}: cantidad no numérica en "${itemRaw || descripcion}"`);
            continue;
        }

        const sku = extraerSkuInventario(itemRaw);
        const categoria = extraerCategoriaInventario(itemRaw);

        items.push({
            sku,
            item_raw: itemRaw,
            nombre: descripcion || sku,
            categoria,
            stock_actual: qty
        });
    }

    return { items, errores };
}

// ==========================================
// 5. PROCESADOR DE VENTAS CSV (QUICKBOOKS)
// ==========================================
function parsearVentasCSV(contenidoTexto) {
    const limpio = String(contenidoTexto || '').replace(/^\uFEFF/, '');
    const lineas = limpio.split(/\r?\n/).filter(l => l.trim() !== '');
    if (lineas.length < 2) {
        return { transacciones: [], resumen: null, errores: ['El archivo de ventas está vacío.'] };
    }

    const sep = lineas[0].includes(';') ? ';' : ',';
    const jerarquia = {};
    const transacciones = [];
    const errores = [];

    let totalVentasComerciales = 0;
    let totalRetencionesIsd = 0;
    let totalNotasCredito = 0;
    let fechaMin = null;
    let fechaMax = null;

    const tiposTransaccion = new Set([
        'Invoice',
        'Credit Memo',
        'Sales Receipt',
        'Statement Charge',
        'Estimate'
    ]);

    for (let i = 1; i < lineas.length; i++) {
        const cols = parsearLineaCSV(lineas[i], sep);
        if (cols.length < 25) continue;

        const tipoTx = (cols[8] || '').trim();

        if (tiposTransaccion.has(tipoTx)) {
            const fechaRaw = (cols[10] || '').trim();
            const fecha = parsearFechaQB(fechaRaw);
            if (!fecha) {
                errores.push(`Fila ${i + 1}: fecha inválida "${fechaRaw}"`);
                continue;
            }

            const monto = parsearNumeroQB(cols[24]);
            if (!Number.isFinite(monto)) {
                errores.push(`Fila ${i + 1}: monto inválido en documento ${(cols[12] || '').trim()}`);
                continue;
            }

            const qty = parsearNumeroQB(cols[18]);
            const precioUnitario = parsearNumeroQB(cols[22]);
            const numDoc = (cols[12] || '').trim();
            const memo = (cols[14] || '').trim();
            const cliente = (cols[16] || '').trim() || 'Cliente General';
            const um = (cols[20] || '').trim();

            const niveles = Object.keys(jerarquia)
                .map(Number)
                .sort((a, b) => a - b)
                .map(k => jerarquia[k])
                .filter(Boolean);

            const seccion = niveles[0] || 'General';
            const etiquetaItem = niveles[niveles.length - 1] || memo || '';
            const categoria = niveles.length > 2 ? niveles[2] : (niveles.length > 1 ? niveles[1] : seccion);
            const sku = extraerSkuVentas(etiquetaItem);
            const esRetencionOImpuesto = seccion.toLowerCase() === 'other charges';

            const periodo = calcularPeriodoMeta(fecha);

            // Clave única determinista para evitar duplicar filas al re-importar
            const hashUnico = crypto
                .createHash('sha256')
                .update(`${i}|${tipoTx}|${fechaRaw}|${numDoc}|${sku}|${etiquetaItem}|${cliente}|${monto.toFixed(4)}`)
                .digest('hex')
                .substring(0, 24);

            if (esRetencionOImpuesto) {
                totalRetencionesIsd += monto;
            } else {
                totalVentasComerciales += monto;
                if (tipoTx === 'Credit Memo' || monto < 0) {
                    totalNotasCredito += monto;
                }
            }

            if (!fechaMin || fecha < fechaMin) fechaMin = fecha;
            if (!fechaMax || fecha > fechaMax) fechaMax = fecha;

            transacciones.push({
                hash_unico: hashUnico,
                seccion,
                categoria,
                etiqueta_item: etiquetaItem,
                sku,
                tipo: tipoTx,
                fecha,
                fecha_raw: fechaRaw,
                anio: periodo.anio,
                mes: periodo.mes,
                ym: periodo.ym,
                quarter: periodo.quarter,
                semester: periodo.semester,
                num_doc: numDoc,
                memo,
                cliente,
                qty: Number.isFinite(qty) ? qty : 0,
                um,
                precio_unitario: Number.isFinite(precioUnitario) ? precioUnitario : 0,
                monto,
                es_retencion_impuesto: esRetencionOImpuesto
            });
        } else {
            // Actualizar jerarquía de encabezados o ignorar filas Total / TOTAL
            for (let colIdx = 0; colIdx < 8; colIdx++) {
                const val = (cols[colIdx] || '').trim();
                if (val) {
                    if (val.startsWith('Total ') || val === 'TOTAL') {
                        // Fila de subtotal/total: no es encabezado de ítem
                    } else {
                        jerarquia[colIdx] = val;
                        Object.keys(jerarquia).forEach(k => {
                            if (Number(k) > colIdx) delete jerarquia[k];
                        });
                    }
                    break;
                }
            }
        }
    }

    const diasCobertura = (fechaMin && fechaMax)
        ? Math.max(1, Math.round((fechaMax.getTime() - fechaMin.getTime()) / (1000 * 60 * 60 * 24)) + 1)
        : 30;
    const mesesCobertura = diasCobertura / 30.4375;

    return {
        transacciones,
        errores,
        resumen: {
            total_lineas: transacciones.length,
            ventas_comerciales_netas: Number(totalVentasComerciales.toFixed(2)),
            retenciones_isd: Number(totalRetencionesIsd.toFixed(2)),
            total_reporte_qb: Number((totalVentasComerciales + totalRetencionesIsd).toFixed(2)),
            notas_credito: Number(totalNotasCredito.toFixed(2)),
            fecha_min: fechaMin,
            fecha_max: fechaMax,
            dias_cobertura: diasCobertura,
            meses_cobertura: Number(mesesCobertura.toFixed(2))
        }
    };
}

// ==========================================
// 6. MOTOR LOGÍSTICO DE REORDEN A ALEMANIA
// ==========================================
function calcularPlanAbastecimiento({
    productos,
    ventasHistoricas,
    mesesVentanaVentas = 11,
    leadTimeDias = 45,
    mesesCoberturaObjetivo = 3
}) {
    const ltDias = Math.max(1, Number(leadTimeDias) || 45);
    const mesesObjetivo = Math.max(0.5, Number(mesesCoberturaObjetivo) || 3);
    const mesesTransito = ltDias / 30.4375;

    // Agrupar ventas por SKU dentro de la ventana seleccionada
    const mapaVentas = new Map();
    for (const v of ventasHistoricas) {
        if (v.es_retencion_impuesto) continue;
        const skuKey = String(v.sku || '').trim();
        if (!skuKey) continue;

        if (!mapaVentas.has(skuKey)) {
            mapaVentas.set(skuKey, {
                sku: skuKey,
                descripcion_venta: v.etiqueta_item || skuKey,
                unidades_vendidas: 0,
                facturacion: 0,
                ultima_venta: v.fecha
            });
        }
        const entry = mapaVentas.get(skuKey);
        entry.unidades_vendidas += Number(v.qty || 0);
        entry.facturacion += Number(v.monto || 0);
        if (v.fecha && (!entry.ultima_venta || new Date(v.fecha) > new Date(entry.ultima_venta))) {
            entry.ultima_venta = v.fecha;
        }
    }

    const divisorMeses = Math.max(0.25, Number(mesesVentanaVentas) || 1);
    const filas = [];
    const skusProcesados = new Set();

    // Cruzar catálogo/inventario actual con ventas históricas
    for (const p of productos) {
        const skuKey = String(p.codigo || '').trim();
        if (skuKey) skusProcesados.add(skuKey);

        const vInfo = mapaVentas.get(skuKey) || {
            unidades_vendidas: 0,
            facturacion: 0,
            ultima_venta: null
        };

        const stockActual = Number(p.stock_actual || 0);
        const ventaMensual = vInfo.unidades_vendidas / divisorMeses;
        const mesesStock = ventaMensual > 0.001
            ? stockActual / ventaMensual
            : (stockActual > 0 ? 999 : 0);

        // Stock objetivo = cobertura deseada + margen de tránsito
        const stockObjetivo = (ventaMensual * mesesObjetivo) + (ventaMensual * mesesTransito * 0.5);
        const pedidoSugerido = ventaMensual > 0
            ? Math.max(0, Math.ceil(stockObjetivo - stockActual))
            : 0;

        let estado = 'optimo';
        let prioridad = 4;
        if (stockActual < 0) {
            estado = 'negativo';
            prioridad = 1;
        } else if (ventaMensual > 0 && mesesStock < mesesTransito + 0.5) {
            estado = 'critico';
            prioridad = 1;
        } else if (ventaMensual > 0 && mesesStock < mesesObjetivo) {
            estado = 'reponer';
            prioridad = 2;
        } else if (ventaMensual === 0 && stockActual > 0) {
            estado = 'sin_rotacion';
            prioridad = 5;
        } else {
            estado = 'optimo';
            prioridad = 3;
        }

        filas.push({
            sku: skuKey || 'S/C',
            nombre: p.nombre || vInfo.descripcion_venta || 'Sin nombre',
            categoria: p.categoria || 'General',
            precio_ref: Number(p.precio || 0),
            stock_actual: stockActual,
            unidades_vendidas: Number(vInfo.unidades_vendidas.toFixed(2)),
            facturacion_2026: Number(vInfo.facturacion.toFixed(2)),
            venta_mensual: Number(ventaMensual.toFixed(2)),
            meses_cobertura: mesesStock === 999 ? null : Number(mesesStock.toFixed(2)),
            pedido_sugerido: pedidoSugerido,
            estado,
            prioridad
        });
    }

    // Detectar SKUs con ventas históricas que no figuran en el último INVENTARIO.csv (probable stock 0)
    for (const [skuKey, vInfo] of mapaVentas.entries()) {
        if (skusProcesados.has(skuKey)) continue;
        if (vInfo.unidades_vendidas <= 0 && vInfo.facturacion <= 0) continue;

        const ventaMensual = vInfo.unidades_vendidas / divisorMeses;
        const stockObjetivo = (ventaMensual * mesesObjetivo) + (ventaMensual * mesesTransito * 0.5);
        const pedidoSugerido = Math.max(0, Math.ceil(stockObjetivo));

        filas.push({
            sku: skuKey,
            nombre: vInfo.descripcion_venta || skuKey,
            categoria: 'No en último inventario',
            precio_ref: 0,
            stock_actual: 0,
            unidades_vendidas: Number(vInfo.unidades_vendidas.toFixed(2)),
            facturacion_2026: Number(vInfo.facturacion.toFixed(2)),
            venta_mensual: Number(ventaMensual.toFixed(2)),
            meses_cobertura: 0,
            pedido_sugerido: pedidoSugerido,
            estado: 'critico',
            prioridad: 1
        });
    }

    filas.sort((a, b) => {
        if (a.prioridad !== b.prioridad) return a.prioridad - b.prioridad;
        return b.facturacion_2026 - a.facturacion_2026;
    });

    const resumen = {
        total_skus: filas.length,
        criticos: filas.filter(f => f.estado === 'critico').length,
        reponer: filas.filter(f => f.estado === 'reponer').length,
        negativos: filas.filter(f => f.estado === 'negativo').length,
        sin_rotacion: filas.filter(f => f.estado === 'sin_rotacion').length,
        unidades_a_pedir: filas.reduce((acc, f) => acc + f.pedido_sugerido, 0)
    };

    return { filas, resumen };
}

module.exports = {
    parsearNumeroQB,
    parsearInventarioCSV,
    parsearVentasCSV,
    calcularPlanAbastecimiento
};