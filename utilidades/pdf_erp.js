const PDFDocument = require('pdfkit');
const crypto = require('crypto');
const { cargarImagenBufferPDF } = require('./pdf_clinico');

function fechaCorta(f) {
    if (!f) return '—';
    const d = new Date(f);
    if (isNaN(d.getTime())) return String(f);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function dinero(v) {
    return `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function transmitirPdfPortalPaciente(res, { clinica, paciente, historia, plan, proximaCita }) {
    const fotosVisibles = (historia?.fotos || []).filter(f => f.visible_paciente !== false);
    const fotoIni = fotosVisibles.find(f => f.tipo === 'inicio');
    const fotoFin = fotosVisibles.find(f => f.tipo === 'final');

    const [logoBuf, bufIni, bufFin] = await Promise.all([
        cargarImagenBufferPDF(clinica.logo_url),
        cargarImagenBufferPDF(fotoIni?.url),
        cargarImagenBufferPDF(fotoFin?.url)
    ]);

    const doc = new PDFDocument({ size: 'A4', margin: 44 });
    const codigoVerif = `PT-${paciente.numero_paciente || '0'}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Historial_Paciente_${paciente.numero_paciente || 'ficha'}.pdf"`);
    doc.pipe(res);

    const colorPrimario = /^#[0-9a-f]{6}$/i.test(clinica.color_primario || '') ? clinica.color_primario : '#0B1120';
    const colorAcento = /^#[0-9a-f]{6}$/i.test(clinica.color_acento || '') ? clinica.color_acento : '#C5A059';

    // 1. ENCABEZADO
    doc.rect(0, 0, doc.page.width, 12).fill(colorPrimario);
    doc.rect(0, 12, doc.page.width, 3).fill(colorAcento);

    let y = 28;
    let xTxt = 44;
    if (logoBuf) {
        try { doc.image(logoBuf, 44, y, { fit: [54, 54] }); xTxt = 108; } catch (e) {}
    }

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(15).text(clinica.nombre || 'Consultorio de Ortodoncia', xTxt, y);
    doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
    const dir = [clinica.ciudad, clinica.direccion].filter(Boolean).join(' · ');
    if (dir) doc.text(dir, xTxt, y + 19, { width: 320 });
    if (clinica.telefono_whatsapp) doc.text(`WhatsApp: ${clinica.telefono_whatsapp}`, xTxt, y + 31);

    doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(8)
        .text('RESUMEN CLÍNICO Y ESTADO DE CUENTA', 360, y, { width: 191, align: 'right' });
    doc.font('Helvetica').fontSize(8)
        .text(`Emitido: ${fechaCorta(new Date())} · ${codigoVerif}`, 360, y + 13, { width: 191, align: 'right' });

    y = 96;
    doc.moveTo(44, y).lineTo(551, y).strokeColor('#CBD5E1').lineWidth(0.8).stroke();

    // 2. FICHA DEL PACIENTE Y TRATAMIENTO
    y += 12;
    doc.roundedRect(44, y, 507, 66, 6).fillAndStroke('#F8FAFC', '#E2E8F0');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(`Paciente: ${paciente.nombre}`, 56, y + 10, { width: 310 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(colorPrimario).text(`Ficha #${paciente.numero_paciente || 'S/N'}`, 390, y + 10, { width: 149, align: 'right' });

    doc.font('Helvetica').fontSize(8.5).fillColor('#334155');
    doc.text(`Cédula / ID: ${paciente.cedula || 'No registrada'}   ·   Tel: ${paciente.telefono || ''}`, 56, y + 26);
    doc.text(`Sistema: ${historia?.sistema_brackets || 'Ortodoncia'} (${historia?.prescripcion_slot || '.022'})   ·   Maloclusión: ${historia?.maloclusion || 'N/A'}`, 56, y + 39);
    const proxTxt = proximaCita ? `${proximaCita.fecha} a las ${proximaCita.hora_inicio}` : 'Por programar';
    doc.text(`Estado: ${(historia?.estado_tratamiento || 'activo').toUpperCase()}   ·   Próxima cita: ${proxTxt}`, 56, y + 52);

    y += 80;

    // 3. FOTOS ANTES Y DESPUÉS (SI ESTÁN VISIBLES)
    if (bufIni || bufFin) {
        doc.fillColor(colorPrimario).font('Helvetica-Bold').fontSize(10.5).text('Seguimiento Fotográfico', 44, y);
        y += 16;
        if (bufIni) {
            try {
                doc.roundedRect(44, y, 245, 138, 6).strokeColor('#E2E8F0').stroke();
                doc.image(bufIni, 50, y + 6, { fit: [233, 110], align: 'center', valign: 'center' });
                doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8).text(`1. Llegada (${fechaCorta(fotoIni.fecha)})`, 44, y + 122, { width: 245, align: 'center' });
            } catch (e) {}
        }
        if (bufFin) {
            try {
                doc.roundedRect(306, y, 245, 138, 6).strokeColor('#E2E8F0').stroke();
                doc.image(bufFin, 312, y + 6, { fit: [233, 110], align: 'center', valign: 'center' });
                doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8).text(`2. Final (${fechaCorta(fotoFin.fecha)})`, 306, y + 122, { width: 245, align: 'center' });
            } catch (e) {}
        }
        y += 152;
    }

    // 4. ESTADO DE CUENTA FINANCIERO
    if (plan && Number(plan.valor_total) > 0) {
        if (y > 620) { doc.addPage(); y = 44; }
        const abonos = Array.isArray(plan.abonos) ? plan.abonos : [];
        const totalAbonado = abonos.reduce((acc, a) => acc + Number(a.monto || 0), 0);
        const saldoPendiente = Math.max(0, Number(plan.valor_total || 0) - totalAbonado);

        doc.fillColor(colorPrimario).font('Helvetica-Bold').fontSize(10.5).text('Estado de Cuenta del Tratamiento', 44, y);
        y += 16;

        doc.roundedRect(44, y, 507, 46, 6).fillAndStroke('#F0FDF4', '#BBF7D0');
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9)
            .text(`Concepto: ${plan.concepto || 'Ortodoncia'}`, 56, y + 9, { width: 480 });
        doc.font('Helvetica').fontSize(8.8).fillColor('#1E293B')
            .text(`Valor Total: ${dinero(plan.valor_total)}   |   Total Abonado: ${dinero(totalAbonado)}   |   Saldo Pendiente: ${dinero(saldoPendiente)}   |   Cuota: ${dinero(plan.valor_cuota_mensual)} (día ${plan.dia_pago_mensual || 5})`, 56, y + 25, { width: 485 });
        y += 56;

        if (abonos.length > 0) {
            doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8).text('Últimos abonos registrados:', 44, y);
            y += 13;
            for (const ab of abonos.slice(-8).reverse()) {
                if (y > 740) { doc.addPage(); y = 44; }
                doc.fillColor('#334155').font('Helvetica').fontSize(8.5)
                    .text(`• ${fechaCorta(ab.fecha)} — ${dinero(ab.monto)} (${ab.metodo || 'Efectivo'}${ab.referencia ? ' · Ref: ' + ab.referencia : ''})`, 52, y);
                y = doc.y + 3;
            }
            y += 8;
        }
    }

    // 5. EVOLUCIONES CLÍNICAS E INDICACIONES
    const evoluciones = Array.isArray(historia?.evoluciones) ? historia.evoluciones.slice(0, 10) : [];
    if (y > 660) { doc.addPage(); y = 44; }
    doc.fillColor(colorPrimario).font('Helvetica-Bold').fontSize(10.5).text(`Historial de Controles (${evoluciones.length})`, 44, y);
    y += 16;

    if (evoluciones.length === 0) {
        doc.fillColor('#64748B').font('Helvetica').fontSize(9).text('Aún no se registran controles clínicos.', 44, y);
    } else {
        for (const ev of evoluciones) {
            if (y > 710) { doc.addPage(); y = 44; }
            const arcos = [ev.arco_superior ? `Sup: ${ev.arco_superior}` : '', ev.arco_inferior ? `Inf: ${ev.arco_inferior}` : ''].filter(Boolean).join(' · ');
            doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8.8)
                .text(`${fechaCorta(ev.fecha)} · ${ev.doctor_nombre || clinica.nombre}${arcos ? '  [' + arcos + ']' : ''}`, 44, y);
            y = doc.y + 2;
            doc.fillColor('#334155').font('Helvetica').fontSize(8.5)
                .text(ev.procedimiento || '', 52, y, { width: 495 });
            y = doc.y + 2;
            if (ev.indicaciones_paciente) {
                doc.fillColor('#047857').font('Helvetica-Oblique').fontSize(8.2)
                    .text(`Indicaciones: ${ev.indicaciones_paciente}`, 52, y, { width: 495 });
                y = doc.y + 2;
            }
            y += 6;
        }
    }

    // PIE DE VERIFICACIÓN
    const yPie = doc.page.height - 42;
    doc.moveTo(44, yPie - 6).lineTo(551, yPie - 6).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.5)
        .text(`Documento generado desde el Portal del Paciente de ${clinica.nombre} · Código ${codigoVerif}`, 44, yPie, { width: 507, align: 'center' });

    doc.end();
}

module.exports = {
    transmitirPdfPortalPaciente
};