const PDFDocument = require('pdfkit');
const crypto = require('crypto');
const { cargarImagenBufferPDF } = require('./pdf_clinico');

function fechaCorta(f) {
    if (!f) return '---';
    const d = new Date(f);
    if (isNaN(d.getTime())) return String(f);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function calcularEdadTexto(fechaNac) {
    if (!fechaNac) return 'No registrada';
    const nac = new Date(fechaNac);
    if (isNaN(nac.getTime())) return String(fechaNac);
    const hoy = new Date();
    let anios = hoy.getFullYear() - nac.getFullYear();
    let meses = hoy.getMonth() - nac.getMonth();
    if (meses < 0 || (meses === 0 && hoy.getDate() < nac.getDate())) {
        anios--;
        meses += 12;
    }
    return `${anios} años, ${meses} m.`;
}

function obtenerColores(clinica) {
    return {
        primario: /^#[0-9a-f]{6}$/i.test(clinica?.color_primario || '') ? clinica.color_primario : '#0B1120',
        acento: /^#[0-9a-f]{6}$/i.test(clinica?.color_acento || '') ? clinica.color_acento : '#C5A059'
    };
}

function encabezadoClinica(doc, clinica, logoBuf, subtitulo, codigo) {
    const col = obtenerColores(clinica);
    doc.rect(0, 0, doc.page.width, 10).fill(col.primario);
    doc.rect(0, 10, doc.page.width, 2.5).fill(col.acento);

    let xTxt = 40;
    if (logoBuf) {
        try { doc.image(logoBuf, 40, 20, { fit: [48, 48] }); xTxt = 98; } catch (e) {}
    }

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(13.5)
        .text(clinica.nombre || 'Consultorio de Ortodoncia', xTxt, 20, { width: 270 });
    doc.fillColor('#475569').font('Helvetica').fontSize(8);
    const dir = [clinica.ciudad, clinica.direccion].filter(Boolean).join(' · ');
    if (dir) doc.text(dir, xTxt, 37, { width: 275 });
    if (clinica.telefono_whatsapp) doc.text(`Tel / WhatsApp: ${clinica.telefono_whatsapp}`, xTxt, 48);

    doc.fillColor(col.primario).font('Helvetica-Bold').fontSize(9)
        .text(subtitulo, 355, 20, { width: 200, align: 'right' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.8)
        .text(codigo, 355, 33, { width: 200, align: 'right' });

    doc.moveTo(40, 74).lineTo(555, 74).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    return { col, y: 82 };
}

function tituloSeccion(doc, y, texto, colorPrimario) {
    doc.rect(40, y, 515, 16).fill(colorPrimario);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5).text(texto, 46, y + 4, { width: 500 });
    return y + 21;
}

function asegurarEspacio(doc, y, requerido) {
    if (y + requerido > doc.page.height - 46) {
        doc.addPage();
        return 36;
    }
    return y;
}

function dibujarParesDosCols(doc, y, pares) {
    const colAncho = 252;
    for (let i = 0; i < pares.length; i += 2) {
        y = asegurarEspacio(doc, y, 16);
        const izq = pares[i];
        const der = pares[i + 1];

        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8)
            .text(`${izq[0]}: `, 44, y, { continued: true, width: colAncho })
            .fillColor('#0F172A').font('Helvetica').text(String(izq[1] || '---'));
        const yIzq = doc.y;

        let yDer = yIzq;
        if (der) {
            doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8)
                .text(`${der[0]}: `, 302, y, { continued: true, width: colAncho })
                .fillColor('#0F172A').font('Helvetica').text(String(der[1] || '---'));
            yDer = doc.y;
        }
        y = Math.max(yIzq, yDer) + 3;
    }
    return y + 3;
}

// ==========================================
// 1. PDF LLENO: HISTORIA CLÍNICA COMPLETA DEL PACIENTE
// ==========================================
async function transmitirPdfHistoriaCompleta(res, { clinica, doctor, paciente, historia }) {
    const [logoBuf, firmaDocBuf] = await Promise.all([
        cargarImagenBufferPDF(clinica.logo_url),
        cargarImagenBufferPDF(doctor?.firma_url)
    ]);

    const doc = new PDFDocument({ size: 'A4', margin: 36 });
    const codigo = `HC-${paciente.numero_paciente || '0'}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Historia_Clinica_${paciente.numero_paciente || 'ficha'}.pdf"`);
    doc.pipe(res);

    const h = historia || {};
    const m1 = h.motivo_antecedentes || {};
    const m2 = h.alertas_sistemicas || {};
    const m3 = h.examen_extraoral || {};
    const m4 = h.examen_funcional_atm || {};
    const m5 = h.examen_intraoral || {};
    const m6 = h.analisis_oclusal || {};
    const m7 = h.estudios_cefalometria || {};
    const m8 = h.diagnostico_integral || {};
    const m9 = h.cementado || {};
    const m10 = h.retencion_alta || {};

    const head = encabezadoClinica(
        doc,
        clinica,
        logoBuf,
        'HISTORIA CLÍNICA DE ORTODONCIA',
        `Ficha #${paciente.numero_paciente || 'S/N'} · ${fechaCorta(new Date())} · ${codigo}`
    );
    let y = head.y;

    // Alertas médicas marcadas
    const alertasActivas = [];
    const mapaAlertas = [
        ['alergia_latex', 'ALERGIA LÁTEX'], ['alergia_niquel', 'ALERGIA NÍQUEL'],
        ['alergia_anestesicos', 'ALERGIA ANESTÉSICOS'], ['diabetes', 'DIABETES'],
        ['coagulacion', 'ALT. COAGULACIÓN'], ['cardiopatia', 'CARDIOPATÍA'],
        ['asma_rinitis', 'ASMA / RINITIS'], ['epilepsia', 'EPILEPSIA'],
        ['osteoporosis', 'OSTEOPOROSIS'], ['embarazo', 'EMBARAZO'],
        ['bifosfonatos', 'BIFOSFONATOS'], ['corticoides', 'CORTICOIDES'],
        ['anticoagulantes', 'ANTICOAGULANTES']
    ];
    for (const [k, lbl] of mapaAlertas) {
        if (m2[k]) alertasActivas.push(lbl);
    }
    const tieneAlergiaTexto = h.alergias && !/^ninguna/i.test(String(h.alergias).trim());
    if (alertasActivas.length > 0 || tieneAlergiaTexto || h.medicacion_actual) {
        doc.roundedRect(40, y, 515, 32, 4).fillAndStroke('#FEF2F2', '#DC2626');
        doc.fillColor('#991B1B').font('Helvetica-Bold').fontSize(8)
            .text('ALERTA MÉDICA:', 48, y + 6, { continued: true })
            .font('Helvetica').text(` ${alertasActivas.join(' · ') || 'Revisar detalle'} | Alergias: ${h.alergias || 'Ninguna'} | Medicación: ${h.medicacion_actual || 'Ninguna'}`, { width: 495 });
        y += 38;
    }

    // MÓDULO 1: FILIACIÓN Y MOTIVO
    y = tituloSeccion(doc, y, '1. FILIACIÓN, MOTIVO DE CONSULTA Y ANTECEDENTES DENTALES', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Paciente', paciente.nombre], ['N.° Ficha', `#${paciente.numero_paciente || 'S/N'}`],
        ['Cédula / Pasaporte', paciente.cedula || 'No registrada'], ['Fecha Nac. / Edad', `${paciente.fecha_nacimiento || '---'} (${calcularEdadTexto(paciente.fecha_nacimiento)})`],
        ['Teléfono / WhatsApp', paciente.telefono], ['Sexo / Ocupación', `${paciente.sexo || '---'} / ${paciente.ocupacion || '---'}`],
        ['Representante Legal', paciente.nombre_representante || 'No aplica'], ['Contacto Emergencia', paciente.contacto_emergencia || '---'],
        ['Ortodoncia previa', `${m1.ortodoncia_previa || 'No'} ${m1.detalle_ortodoncia_previa ? '(' + m1.detalle_ortodoncia_previa + ')' : ''}`], ['Traumatismo dental', `${m1.traumatismo_dental || 'No'} ${m1.detalle_traumatismo ? '(' + m1.detalle_traumatismo + ')' : ''}`],
        ['Extracciones previas', m1.extracciones_previas || 'Ninguna'], ['Higiene / Últ. Profilaxis', `${m1.frecuencia_cepillado || '---'} · ${m1.ultima_profilaxis || '---'}`]
    ]);
    if (m1.motivo_textual) {
        y = asegurarEspacio(doc, y, 22);
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8).text('Motivo de consulta (textual): ', 44, y, { continued: true })
            .fillColor('#0F172A').font('Helvetica-Oblique').text(`"${m1.motivo_textual}"`, { width: 505 });
        y = doc.y + 6;
    }

    // MÓDULO 2: ANAMNESIS MÉDICA
    y = asegurarEspacio(doc, y, 65);
    y = tituloSeccion(doc, y, '2. ANAMNESIS MÉDICA Y CRECIMIENTO', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Alergias declaradas', h.alergias || 'Ninguna conocida'], ['Condiciones marcadas', alertasActivas.join(', ') || 'Ninguna'],
        ['Medicación actual', h.medicacion_actual || 'Ninguna'], ['Antecedentes sistémicos', h.antecedentes_medicos || 'Sin antecedentes relevantes'],
        ['Maduración / Estirón puberal', m2.estiron_puberal || 'No aplica / Adulto'], ['Estado del tratamiento', String(h.estado_tratamiento || 'activo').toUpperCase()]
    ]);

    // MÓDULO 3: EXTRAORAL Y ESTÉTICA
    y = asegurarEspacio(doc, y, 80);
    y = tituloSeccion(doc, y, '3. EXAMEN EXTRAORAL Y ESTÉTICA FACIAL', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Biotipo facial', m3.biotipo_facial], ['Simetría facial', m3.simetria_facial],
        ['Tercio inferior', m3.tercio_inferior], ['Sellado labial', m3.sellado_labial],
        ['Perfil facial', m3.perfil_facial], ['Ángulo nasolabial', m3.angulo_nasolabial],
        ['Línea E (Sup / Inf)', `${m3.linea_e_labio_sup || 'Normal'} / ${m3.linea_e_labio_inf || 'Normal'}`], ['Exposición gingival', m3.exposicion_gingival],
        ['Arco de sonrisa', m3.arco_sonrisa], ['Corredores bucales / L. Media', `${m3.corredores_bucales || 'Normales'} · ${m3.linea_media_facial || 'Coincidente'}`]
    ]);

    // MÓDULO 4: FUNCIONAL, HÁBITOS Y ATM
    y = asegurarEspacio(doc, y, 75);
    y = tituloSeccion(doc, y, '4. ANÁLISIS FUNCIONAL, HÁBITOS Y ATM (RC - MIC)', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Respiración', m4.respiracion], ['Deglución', m4.deglucion],
        ['Hábitos parafuncionales', m4.habitos], ['Bruxismo', m4.bruxismo],
        ['Ruidos ATM', m4.atm_ruidos], ['Dolor ATM / Muscular', m4.atm_dolor],
        ['Apertura máxima (mm)', m4.apertura_maxima_mm || '---'], ['Patrón de apertura', m4.patron_apertura],
        ['Discrepancia RC-MIC', m4.discrepancia_rc_mic], ['Detalle RC-MIC', m4.detalle_rc_mic || '---']
    ]);

    // MÓDULO 5: INTRAORAL, PERIODONTAL Y ODONTOGRAMA
    y = asegurarEspacio(doc, y, 85);
    y = tituloSeccion(doc, y, '5. EXAMEN INTRAORAL, PERIODONTAL Y HALLAZGOS ODONTOGRAMA FDI', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Tipo de dentición', m5.tipo_denticion], ['Higiene oral', m5.higiene_oral],
        ['Biotipo gingival', m5.biotipo_gingival], ['Inflamación / Sangrado', m5.inflamacion_sangrado],
        ['Recesiones gingivales', m5.recesiones_gingivales], ['Amígdalas', m5.amigdalas]
    ]);
    doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8).text('Tejidos blandos / Frenillos: ', 44, y, { continued: true })
        .fillColor('#0F172A').font('Helvetica').text(m5.tejidos_blandos_frenillos || 'Sin hallazgos patológicos', { width: 505 });
    y = doc.y + 4;

    const odontoEntries = Object.entries(h.odontograma_notas || {}).filter(([, v]) => v);
    const odontoTxt = odontoEntries.length > 0
        ? odontoEntries.map(([pieza, est]) => `Pieza ${pieza}: ${est.toUpperCase()}`).join('   |   ')
        : 'Sin hallazgos marcados en odontograma.';
    doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8).text('Odontograma FDI: ', 44, y, { continued: true })
        .fillColor('#0F172A').font('Helvetica').text(odontoTxt, { width: 505 });
    y = doc.y + 8;

    // MÓDULO 6: OCLUSAL Y ESPACIO
    y = asegurarEspacio(doc, y, 90);
    y = tituloSeccion(doc, y, '6. ANÁLISIS OCLUSAL (3 PLANOS) Y ANÁLISIS DE ESPACIO', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Clasificación General', h.maloclusion], ['Mordida Vertical', m6.mordida_vertical],
        ['Relación Molar (Der / Izq)', `${m6.molar_der || '---'} / ${m6.molar_izq || '---'}`], ['Relación Canina (Der / Izq)', `${m6.canina_der || '---'} / ${m6.canina_izq || '---'}`],
        ['Overjet / Overbite', `${m6.overjet_mm || '---'} mm  /  ${m6.overbite_mm || '---'}`], ['Curva de Spee', m6.curva_spee],
        ['Mordida Cruzada', m6.mordida_cruzada], ['Líneas Medias (Sup / Inf)', `${m6.linea_media_sup || '---'} / ${m6.linea_media_inf || '---'}`],
        ['Discrepancia Espacio (Sup / Inf)', `${m6.discrepancia_sup_mm || '---'} mm / ${m6.discrepancia_inf_mm || '---'} mm`], ['Índice de Bolton (Ant / Tot)', `${m6.bolton_anterior || 'Normal'} / ${m6.bolton_total || 'Normal'}`]
    ]);

    // MÓDULO 7: IMAGENOLOGÍA Y CEFALOMETRÍA
    y = asegurarEspacio(doc, y, 105);
    y = tituloSeccion(doc, y, '7. ESTUDIOS IMAGENOLÓGICOS Y CEFALOMETRÍA', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Fecha Rx Panorámica', m7.fecha_panoramica || '---'], ['Estado Radicular / Crestas', `${m7.estado_radicular || 'Normal'} / ${m7.crestas_oseas || 'Normales'}`],
        ['Terceros Molares (18/28/38/48)', m7.terceros_molares || '---'], ['Estadio CVM (Crecimiento)', m7.cvm_estadio || 'No evaluado'],
        ['Hallazgos Panorámica', m7.hallazgos_panoramica || '---'], ['Estudios Adjuntos', m7.estudios_adjuntos || '---']
    ]);
    y = asegurarEspacio(doc, y, 42);
    const cefaloLinea1 = `SNA (82°): ${m7.sna || '--'}   |   SNB (80°): ${m7.snb || '--'}   |   ANB (2°): ${m7.anb || '--'}   |   Wits (0mm): ${m7.wits || '--'}   |   FMA (25°): ${m7.fma || '--'}`;
    const cefaloLinea2 = `Eje Facial (90°): ${m7.eje_facial || '--'}   |   U1-SN (103°): ${m7.u1_sn || '--'}   |   IMPA (92°): ${m7.impa || '--'}   |   Interincisivo (131°): ${m7.interincisivo || '--'}`;
    doc.roundedRect(40, y, 515, 32, 4).fillAndStroke('#F8FAFC', '#CBD5E1');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7.8).text(cefaloLinea1, 48, y + 6, { width: 500 });
    doc.text(cefaloLinea2, 48, y + 18, { width: 500 });
    y += 40;

    // MÓDULO 8: DIAGNÓSTICO INTEGRAL Y PLAN
    y = asegurarEspacio(doc, y, 110);
    y = tituloSeccion(doc, y, '8. DIAGNÓSTICO INTEGRAL Y PLAN DE TRATAMIENTO', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Diagnóstico Esqueletal', m8.esqueletal || '---'], ['Diagnóstico Dental', m8.dental || '---'],
        ['Diagnóstico Funcional', m8.funcional || '---'], ['Periodontal / Estético', m8.periodontal_estetico || '---'],
        ['Sistema / Prescripción', `${h.sistema_brackets || '---'} (${h.prescripcion_slot || '.022'})`], ['Inicio / Duración Est.', `${h.fecha_inicio_tratamiento || '---'} · ${h.duracion_estimada_meses || 18} meses`],
        ['Manejo de Espacio', `${m8.manejo_espacio || '---'} ${m8.piezas_extraccion ? '(' + m8.piezas_extraccion + ')' : ''}`], ['Anclaje / Auxiliares', `${m8.tipo_anclaje || '---'} · ${m8.auxiliares || '---'}`],
        ['Interconsultas', m8.interconsultas || 'Ninguna'], ['Pronóstico / Retención Prev.', `${m8.pronostico || 'Favorable'} · ${m8.plan_retencion_previsto || '---'}`]
    ]);
    if (h.diagnostico_plan) {
        y = asegurarEspacio(doc, y, 25);
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8).text('Objetivos y Secuencia Clínica: ', 44, y, { continued: true })
            .fillColor('#0F172A').font('Helvetica').text(h.diagnostico_plan, { width: 505 });
        y = doc.y + 8;
    }

    // MÓDULO 9: CEMENTADO Y EVOLUCIONES
    y = asegurarEspacio(doc, y, 75);
    y = tituloSeccion(doc, y, '9. HOJA DE CEMENTADO (BONDING) Y EVOLUCIONES CLÍNICAS', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Cementado Sup / Inf', `${m9.fecha_sup || '---'}  /  ${m9.fecha_inf || '---'}`], ['Adhesivo / Resina', m9.adhesivo_resina || '---'],
        ['Altura Brackets', m9.altura_brackets || '---'], ['Tubos / Bandas', m9.tubos_bandas || '---']
    ]);

    const evoluciones = Array.isArray(h.evoluciones) ? h.evoluciones.slice(0, 20) : [];
    if (evoluciones.length === 0) {
        doc.fillColor('#64748B').font('Helvetica').fontSize(8).text('Aún no se registran controles mensuales.', 44, y);
        y = doc.y + 8;
    } else {
        for (const ev of evoluciones) {
            y = asegurarEspacio(doc, y, 42);
            const arcos = [ev.arco_superior ? `Sup: ${ev.arco_superior}` : '', ev.arco_inferior ? `Inf: ${ev.arco_inferior}` : ''].filter(Boolean).join(' | ');
            const semaf = `Higiene: ${ev.higiene || 'Buena'} · Coop: ${ev.cooperacion || 'Buena'}${ev.brackets_despegados ? ' · Despegados: ' + ev.brackets_despegados : ''}`;
            doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8)
                .text(`${fechaCorta(ev.fecha)} · ${ev.doctor_nombre || clinica.nombre}${arcos ? '  [' + arcos + ']' : ''}`, 44, y);
            y = doc.y + 1;
            doc.fillColor('#334155').font('Helvetica').fontSize(7.8)
                .text(`${ev.procedimiento || ''}${ev.mecanica_aplicada ? ' | Mecánica: ' + ev.mecanica_aplicada : ''}`, 50, y, { width: 500 });
            y = doc.y + 1;
            doc.fillColor('#64748B').font('Helvetica-Oblique').fontSize(7.4).text(semaf, 50, y, { width: 500 });
            y = doc.y + 5;
        }
    }

    // MÓDULO 10: RETENCIÓN Y ALTA
    y = asegurarEspacio(doc, y, 125);
    y = tituloSeccion(doc, y, '10. FINALIZACIÓN, ALTA Y CONTROLES DE RETENCIÓN', head.col.primario);
    y = dibujarParesDosCols(doc, y, [
        ['Rx Final / Paralelismo', m10.rx_final_paralelismo || 'Pendiente'], ['Fecha Entrega Retenedores', m10.fecha_entrega_retenedores || '---'],
        ['Retenedor Superior', m10.retenedor_sup || '---'], ['Retenedor Inferior', m10.retenedor_inf || '---'],
        ['Controles (1m / 3m)', `${m10.control_1m || '---'}  /  ${m10.control_3m || '---'}`], ['Controles (6m / 12m)', `${m10.control_6m || '---'}  /  ${m10.control_12m || '---'}`]
    ]);
    if (m10.objetivos_cumplidos) {
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.8).text('Evaluación de Alta: ', 44, y, { continued: true })
            .fillColor('#0F172A').font('Helvetica').text(m10.objetivos_cumplidos, { width: 505 });
        y = doc.y + 8;
    }

    // FIRMA DEL DOCTOR
    y = asegurarEspacio(doc, y, 88);
    y += 18;
    if (firmaDocBuf) {
        try { doc.image(firmaDocBuf, 200, y - 16, { fit: [195, 50], align: 'center', valign: 'bottom' }); } catch (e) {}
    }
    doc.moveTo(190, y + 38).lineTo(405, y + 38).strokeColor('#334155').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9)
        .text(doctor?.nombre || clinica.responsable || clinica.nombre, 150, y + 43, { width: 295, align: 'center' });
    doc.fillColor('#475569').font('Helvetica').fontSize(8)
        .text(`${doctor?.especialidad || 'Ortodoncia'}${doctor?.registro_profesional ? ' · Reg. Prof: ' + doctor.registro_profesional : ''}`, 150, y + 55, { width: 295, align: 'center' });

    doc.end();
}

// ==========================================
// 2. PDF EN BLANCO IMPRIMIBLE (PARA LLENAR CON ESFERO)
// ==========================================
function dibujarLineaCampo(doc, x, y, etiqueta, anchoTotal) {
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(7.8).text(etiqueta, x, y);
    const wEt = doc.widthOfString(etiqueta) + 4;
    doc.moveTo(x + wEt, y + 9).lineTo(x + anchoTotal, y + 9).strokeColor('#94A3B8').lineWidth(0.55).stroke();
}

function dibujarFilaCasillas(doc, x, y, titulo, opciones) {
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7.6).text(titulo, x, y);
    let cx = x + doc.widthOfString(titulo) + 6;
    doc.font('Helvetica').fontSize(7.5).fillColor('#334155');
    for (const op of opciones) {
        const anchoOp = 12 + doc.widthOfString(op) + 8;
        if (cx + anchoOp > 555) {
            y += 13;
            cx = x + 10;
        }
        doc.rect(cx, y + 0.5, 7, 7).lineWidth(0.65).strokeColor('#475569').stroke();
        doc.text(op, cx + 10, y);
        cx += anchoOp;
    }
    return y + 14;
}

function dibujarOdontogramaEsfero(doc, yInicio) {
    let y = yInicio;
    const dibujarFilaDientes = (izqArr, derArr, yFila, altoCaja) => {
        const w = 28;
        const gap = 2.5;
        let x = 44;
        for (const n of izqArr) {
            doc.rect(x, yFila, w, altoCaja).lineWidth(0.6).strokeColor('#64748B').stroke();
            doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7).text(String(n), x, yFila + 2, { width: w, align: 'center' });
            x += w + gap;
        }
        // Línea media vertical
        doc.moveTo(x + 4, yFila - 2).lineTo(x + 4, yFila + altoCaja + 2).strokeColor('#0F172A').lineWidth(1).stroke();
        x += 10;
        for (const n of derArr) {
            doc.rect(x, yFila, w, altoCaja).lineWidth(0.6).strokeColor('#64748B').stroke();
            doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7).text(String(n), x, yFila + 2, { width: w, align: 'center' });
            x += w + gap;
        }
    };

    const dibujarFilaDeciduos = (izqArr, derArr, yFila) => {
        const w = 28;
        const gap = 2.5;
        let x = 44 + 3 * (w + gap); // Centrado respecto a permanentes
        for (const n of izqArr) {
            doc.rect(x, yFila, w, 17).lineWidth(0.5).strokeColor('#94A3B8').stroke();
            doc.fillColor('#475569').font('Helvetica').fontSize(6.8).text(String(n), x, yFila + 2, { width: w, align: 'center' });
            x += w + gap;
        }
        x += 10;
        for (const n of derArr) {
            doc.rect(x, yFila, w, 17).lineWidth(0.5).strokeColor('#94A3B8').stroke();
            doc.fillColor('#475569').font('Helvetica').fontSize(6.8).text(String(n), x, yFila + 2, { width: w, align: 'center' });
            x += w + gap;
        }
    };

    dibujarFilaDientes([18, 17, 16, 15, 14, 13, 12, 11], [21, 22, 23, 24, 25, 26, 27, 28], y, 22);
    y += 24;
    dibujarFilaDeciduos([55, 54, 53, 52, 51], [61, 62, 63, 64, 65], y);
    y += 19;
    doc.moveTo(44, y).lineTo(548, y).strokeColor('#0F172A').lineWidth(0.8).stroke();
    y += 3;
    dibujarFilaDeciduos([85, 84, 83, 82, 81], [71, 72, 73, 74, 75], y);
    y += 19;
    dibujarFilaDientes([48, 47, 46, 45, 44, 43, 42, 41], [31, 32, 33, 34, 35, 36, 37, 38], y, 22);
    y += 25;

    doc.fillColor('#475569').font('Helvetica').fontSize(6.8)
        .text('Clave sugerida para esfero:  X = Ausente  |  EX = Extracción  |  R = Retenido  |  C = Caries  |  E = Endodoncia  |  I = Implante  |  B = Banda/Tubo  |  A = Anquilosis', 44, y, { width: 510 });
    return y + 13;
}

async function transmitirPdfHistoriaBlanco(res, { clinica }) {
    const logoBuf = await cargarImagenBufferPDF(clinica.logo_url);
    const doc = new PDFDocument({ size: 'A4', margin: 36 });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Historia_Clinica_Ortodoncia_Blanco_${clinica.slug || 'clinica'}.pdf"`);
    doc.pipe(res);

    // ================= PÁGINA 1 =================
    const head = encabezadoClinica(
        doc,
        clinica,
        logoBuf,
        'HISTORIA CLÍNICA DE ORTODONCIA',
        'Ficha N.°: _________   Fecha: ____/____/20____'
    );
    const cp = head.col.primario;
    let y = head.y;

    // 1. FILIACIÓN
    y = tituloSeccion(doc, y, '1. FILIACIÓN, MOTIVO DE CONSULTA Y ANTECEDENTES DENTALES', cp);
    dibujarLineaCampo(doc, 42, y, 'Apellidos y Nombres:', 340);
    dibujarLineaCampo(doc, 390, y, 'Cédula / ID:', 163);
    y += 18;
    dibujarLineaCampo(doc, 42, y, 'Fecha Nac.:', 130);
    dibujarLineaCampo(doc, 180, y, 'Edad:', 80);
    dibujarLineaCampo(doc, 268, y, 'Sexo (M/F):', 85);
    dibujarLineaCampo(doc, 360, y, 'WhatsApp / Tel:', 193);
    y += 18;
    dibujarLineaCampo(doc, 42, y, 'Dirección:', 295);
    dibujarLineaCampo(doc, 345, y, 'Ocupación / Colegio:', 208);
    y += 18;
    dibujarLineaCampo(doc, 42, y, 'Representante (si menor):', 265);
    dibujarLineaCampo(doc, 315, y, 'Contacto Emergencia:', 238);
    y += 18;
    dibujarLineaCampo(doc, 42, y, 'Motivo de consulta (textual):', 511);
    y += 17;
    doc.moveTo(42, y + 7).lineTo(553, y + 7).strokeColor('#94A3B8').lineWidth(0.55).stroke();
    y += 15;
    y = dibujarFilaCasillas(doc, 42, y, 'Ortodoncia previa:', ['No', 'Sí (finalizada)', 'Sí (inconclusa)']) - 2;
    dibujarLineaCampo(doc, 42, y, 'Traumatismos / Extracciones previas / Última profilaxis:', 511);
    y += 20;

    // 2. ANAMNESIS MÉDICA
    y = tituloSeccion(doc, y, '2. ANAMNESIS MÉDICA Y ALERTAS CLÍNICAS (MARQUE CON X LO QUE APLIQUE)', cp);
    y = dibujarFilaCasillas(doc, 42, y, 'Alergias:', ['Ninguna', 'Látex', 'Níquel/Metales', 'Anestésicos', 'Acrílicos', 'Medicamentos']);
    y = dibujarFilaCasillas(doc, 42, y, 'Sistémicas:', ['Diabetes', 'Cardiopatía', 'Coagulación', 'Asma/Rinitis', 'Epilepsia', 'Osteoporosis', 'Embarazo']);
    y = dibujarFilaCasillas(doc, 42, y, 'Fármacos:', ['Ninguno', 'Bifosfonatos', 'Corticoides', 'Anticoagulantes', 'AINEs frecuentes']);
    dibujarLineaCampo(doc, 42, y, 'Detalle alergias / medicación / cirugías:', 511);
    y += 18;
    y = dibujarFilaCasillas(doc, 42, y, 'Crecimiento (jóvenes):', ['Adulto / No aplica', 'Pre-pico puberal', 'En estirón puberal', 'Post-pico']);
    y += 4;

    // 3. EXAMEN EXTRAORAL
    y = tituloSeccion(doc, y, '3. EXAMEN EXTRAORAL Y ESTÉTICA FACIAL', cp);
    y = dibujarFilaCasillas(doc, 42, y, 'Biotipo facial:', ['Mesofacial', 'Dolicofacial', 'Braquifacial']);
    y = dibujarFilaCasillas(doc, 42, y, 'Simetría / Tercio Inf.:', ['Simétrico', 'Asimetría Der.', 'Asimetría Izq.', 'Tercio Inf. Normal', 'Aumentado', 'Disminuido']);
    y = dibujarFilaCasillas(doc, 42, y, 'Perfil / Labios:', ['Recto', 'Convexo', 'Cóncavo', 'Sellado Competente', 'Incompetente']);
    y = dibujarFilaCasillas(doc, 42, y, 'Ángulo Nasolabial:', ['Normal (90-110°)', 'Agudo', 'Obtuso']);
    y = dibujarFilaCasillas(doc, 42, y, 'Línea E Ricketts:', ['Labio Sup: Norm / Prot / Retr', 'Labio Inf: Norm / Prot / Retr']);
    y = dibujarFilaCasillas(doc, 42, y, 'Sonrisa:', ['Exp. Gingival Normal', 'Sonrisa Gingival (___mm)', 'Arco Consonante', 'Plano', 'Invertido']);
    y = dibujarFilaCasillas(doc, 42, y, 'Corredores / L. Media:', ['Normales', 'Estrechos', 'Amplios', 'L. Media Coincidente', 'Desv. Der(__mm)', 'Desv. Izq(__mm)']);
    y += 4;

    // 4. FUNCIONAL, HÁBITOS Y ATM
    y = tituloSeccion(doc, y, '4. ANÁLISIS FUNCIONAL, HÁBITOS Y ATM (FILOSOFÍA RC - MIC)', cp);
    y = dibujarFilaCasillas(doc, 42, y, 'Respiración / Deglución:', ['Nasal', 'Bucal', 'Mixta', 'Deglución Normal', 'Atípica / Interp. Lingual']);
    y = dibujarFilaCasillas(doc, 42, y, 'Hábitos / Bruxismo:', ['Ninguno', 'Succión digital', 'Onicofagia', 'Queilofagia', 'Bruxismo Noct.', 'Bruxismo Diurno']);
    y = dibujarFilaCasillas(doc, 42, y, 'ATM Ruidos / Dolor:', ['Sin ruidos', 'Clic Der.', 'Clic Izq.', 'Bilateral', 'Crepitación', 'Dolor Articular', 'Dolor Muscular']);
    dibujarLineaCampo(doc, 42, y, 'Apertura máx. (mm):', 135);
    dibujarLineaCampo(doc, 185, y, 'Patrón (Recto/Desv/Defl):', 175);
    dibujarLineaCampo(doc, 368, y, 'Desliz. RC-MIC (mm):', 185);

    // ================= PÁGINA 2 =================
    doc.addPage();
    y = 32;

    // 5. INTRAORAL, PERIODONTAL Y ODONTOGRAMA
    y = tituloSeccion(doc, y, '5. EXAMEN INTRAORAL, PERIODONTAL Y ODONTOGRAMA FDI', cp);
    y = dibujarFilaCasillas(doc, 42, y, 'Dentición / Higiene:', ['Decidua', 'Mixta Temp.', 'Mixta Tardía', 'Permanente', 'Higiene Buena', 'Regular', 'Deficiente']);
    y = dibujarFilaCasillas(doc, 42, y, 'Periodonto:', ['Biotipo Grueso', 'Biotipo Fino', 'Sangrado Ausente', 'Localizado', 'Generalizado']);
    dibujarLineaCampo(doc, 42, y, 'Recesiones gingivales (piezas):', 250);
    dibujarLineaCampo(doc, 300, y, 'Frenillos / Mucosas / Amígdalas:', 253);
    y += 19;
    y = dibujarOdontogramaEsfero(doc, y);
    y += 4;

    // 6. ANÁLISIS OCLUSAL (3 PLANOS) Y ESPACIO
    y = tituloSeccion(doc, y, '6. ANÁLISIS OCLUSAL (3 PLANOS) Y ANÁLISIS DE ESPACIO / BOLTON', cp);
    y = dibujarFilaCasillas(doc, 42, y, 'Molar Der:', ['Clase I', 'Clase II (1/2)', 'Clase II Comp.', 'Clase III']);
    y = dibujarFilaCasillas(doc, 42, y, 'Molar Izq:', ['Clase I', 'Clase II (1/2)', 'Clase II Comp.', 'Clase III']);
    y = dibujarFilaCasillas(doc, 42, y, 'Canina Der / Izq:', ['Der: I / II / III', 'Izq: I / II / III']);
    dibujarLineaCampo(doc, 42, y, 'Overjet (mm):', 120);
    dibujarLineaCampo(doc, 170, y, 'Overbite (mm/%):', 135);
    dibujarLineaCampo(doc, 315, y, 'Curva Spee (mm):', 115);
    dibujarLineaCampo(doc, 438, y, 'Mord. Abierta/Prof:', 115);
    y += 18;
    y = dibujarFilaCasillas(doc, 42, y, 'Transversal:', ['Sin mord. cruzada', 'Unilateral Der.', 'Unilateral Izq.', 'Bilateral', 'Anterior', 'Brodie / Tijera']);
    dibujarLineaCampo(doc, 42, y, 'L. Media Sup (mm):', 165);
    dibujarLineaCampo(doc, 215, y, 'L. Media Inf (mm):', 165);
    dibujarLineaCampo(doc, 388, y, 'Bolton (Ant / Tot):', 165);
    y += 18;
    dibujarLineaCampo(doc, 42, y, 'Discrepancia Espacio Sup (+/- mm):', 250);
    dibujarLineaCampo(doc, 302, y, 'Discrepancia Espacio Inf (+/- mm):', 251);
    y += 20;

    // 7. IMAGENOLOGÍA Y CEFALOMETRÍA
    y = tituloSeccion(doc, y, '7. ESTUDIOS IMAGENOLÓGICOS Y CEFALOMETRÍA', cp);
    y = dibujarFilaCasillas(doc, 42, y, 'Estudios solicitados:', ['Rx Panorámica', 'Cefalométrica Lat.', 'Fotos Intra/Extra', 'Escaneo 3D (STL)', 'CBCT', 'Montaje Articulador']);
    dibujarLineaCampo(doc, 42, y, 'Fecha Rx / Estado radicular / Crestas óseas:', 511);
    y += 17;
    dibujarLineaCampo(doc, 42, y, 'Terceros molares (18/28/38/48) / Hallazgos patológicos:', 511);
    y += 19;

    // Tabla cefalométrica 2 bloques lado a lado
    const filasCef = [
        ['SNA', '82° ± 2°', 'Eje Facial (Ricketts)', '90° ± 3°'],
        ['SNB', '80° ± 2°', 'U1 - SN (Incisivo Sup.)', '103° ± 5°'],
        ['ANB', '2° ± 2°', 'IMPA (Incisivo Inf.)', '92° ± 5°'],
        ['Wits (mm)', '0 a -1 mm', 'Áng. Interincisivo', '131° ± 6°'],
        ['FMA / GoGn-SN', '25° / 32°', 'Maduración CVM', 'Estadio I - VI']
    ];
    doc.rect(42, y, 511, 15).fill('#E2E8F0');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7.5);
    doc.text('Medida Esqueletal', 46, y + 4); doc.text('Norma', 142, y + 4); doc.text('Paciente', 202, y + 4);
    doc.text('Medida Dental / Crec.', 302, y + 4); doc.text('Norma', 412, y + 4); doc.text('Paciente', 475, y + 4);
    y += 15;
    for (const r of filasCef) {
        doc.rect(42, y, 511, 17).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
        doc.moveTo(296, y).lineTo(296, y + 17).stroke();
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7.5).text(r[0], 46, y + 5);
        doc.fillColor('#64748B').font('Helvetica').text(r[1], 142, y + 5);
        doc.moveTo(202, y + 13).lineTo(286, y + 13).strokeColor('#94A3B8').stroke();
        doc.fillColor('#0F172A').font('Helvetica-Bold').text(r[2], 302, y + 5);
        doc.fillColor('#64748B').font('Helvetica').text(r[3], 412, y + 5);
        doc.moveTo(475, y + 13).lineTo(545, y + 13).strokeColor('#94A3B8').stroke();
        y += 17;
    }

    // ================= PÁGINA 3 =================
    doc.addPage();
    y = 32;

    // 8. DIAGNÓSTICO Y PLAN
    y = tituloSeccion(doc, y, '8. DIAGNÓSTICO INTEGRAL Y PLAN DE TRATAMIENTO', cp);
    dibujarLineaCampo(doc, 42, y, 'Diagnóstico Esqueletal:', 511); y += 17;
    dibujarLineaCampo(doc, 42, y, 'Diagnóstico Dental:', 511); y += 17;
    dibujarLineaCampo(doc, 42, y, 'Diagnóstico Funcional / Periodontal / Estético:', 511); y += 19;
    y = dibujarFilaCasillas(doc, 42, y, 'Manejo espacio:', ['Sin extracciones', 'Extracciones (piezas:________)', 'IPR / Stripping', 'Expansión', 'Distalización']);
    y = dibujarFilaCasillas(doc, 42, y, 'Anclaje / Slot:', ['Mínimo', 'Moderado', 'Máximo', 'Microimplantes (TADs)', 'Slot .022', 'Slot .018', 'Alineadores']);
    dibujarLineaCampo(doc, 42, y, 'Sistema / Prescripción / Auxiliares:', 340);
    dibujarLineaCampo(doc, 390, y, 'Duración Est.:', 163); y += 17;
    dibujarLineaCampo(doc, 42, y, 'Interconsultas / Pronóstico / Plan de Retención:', 511); y += 20;

    // 9. CEMENTADO Y CUADRÍCULA DE EVOLUCIONES
    y = tituloSeccion(doc, y, '9. HOJA DE CEMENTADO (BONDING) Y CONTROLES MENSUALES', cp);
    dibujarLineaCampo(doc, 42, y, 'Fecha Cementado Sup:', 165);
    dibujarLineaCampo(doc, 215, y, 'Inf:', 115);
    dibujarLineaCampo(doc, 338, y, 'Adhesivo / Tubos / Bandas:', 215);
    y += 18;

    // Tabla de controles en blanco (10 filas)
    doc.rect(42, y, 511, 15).fill('#E2E8F0');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(7.2);
    doc.text('Fecha', 46, y + 4);
    doc.text('Arcos Sup / Inf', 102, y + 4);
    doc.text('Procedimiento / Mecánica / Elásticos / Despegados', 196, y + 4);
    doc.text('Hig / Coop', 442, y + 4);
    doc.text('Firma', 506, y + 4);
    y += 15;

    for (let i = 0; i < 10; i++) {
        doc.rect(42, y, 511, 22).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
        doc.moveTo(98, y).lineTo(98, y + 22).stroke();
        doc.moveTo(192, y).lineTo(192, y + 22).stroke();
        doc.moveTo(438, y).lineTo(438, y + 22).stroke();
        doc.moveTo(500, y).lineTo(500, y + 22).stroke();
        y += 22;
    }
    y += 10;

    // 10. ALTA, RETENCIÓN Y FIRMA DE VERACIDAD
    y = tituloSeccion(doc, y, '10. FINALIZACIÓN, RETENCIÓN Y DECLARACIÓN DE VERACIDAD', cp);
    dibujarLineaCampo(doc, 42, y, 'Retenedor Sup:', 180);
    dibujarLineaCampo(doc, 230, y, 'Retenedor Inf:', 180);
    dibujarLineaCampo(doc, 418, y, 'Fecha Alta:', 135);
    y += 18;
    dibujarLineaCampo(doc, 42, y, 'Controles Retención —  1m: ________   3m: ________   6m: ________   12m: ________', 511);
    y += 19;

    doc.roundedRect(42, y, 511, 34, 4).fillAndStroke('#F8FAFC', '#CBD5E1');
    doc.fillColor('#334155').font('Helvetica').fontSize(7.4)
        .text('DECLARACIÓN DE VERACIDAD: Certifico que la información médica y antecedentes declarados en esta historia clínica son verídicos y completos, comprometiéndome a notificar oportunamente cualquier cambio en mi estado de salud o medicación durante el tratamiento de ortodoncia.', 48, y + 6, { width: 499, align: 'justify', lineGap: 2 });
    y += 66;

    // Dos bloques de firma a mano
    doc.moveTo(62, y).lineTo(252, y).strokeColor('#334155').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8).text('Firma Paciente / Representante Legal', 62, y + 4, { width: 190, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.3).text('Cédula / ID: _______________________', 62, y + 16, { width: 190, align: 'center' });

    doc.moveTo(335, y).lineTo(525, y).strokeColor('#334155').lineWidth(0.8).stroke();
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8).text('Firma y Sello del Ortodoncista', 335, y + 4, { width: 190, align: 'center' });
    doc.fillColor('#64748B').font('Helvetica').fontSize(7.3).text(`${clinica.responsable || clinica.nombre}`, 335, y + 16, { width: 190, align: 'center' });

    doc.end();
}

module.exports = {
    transmitirPdfHistoriaCompleta,
    transmitirPdfHistoriaBlanco
};
