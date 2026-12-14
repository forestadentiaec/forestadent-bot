require('dotenv').config();
const express = require('express');
const session = require('express-session');
const mongoose = require('mongoose');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', './vistas');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.static('public'));

app.use(session({
    secret: process.env.SESSION_SECRET || 'foresta_b2b_seguridad_extrema_2026',
    resave: false,
    saveUninitialized: false
}));

mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('✅ Conectado a MongoDB Atlas'))
    .catch(err => console.error('❌ Error conectando a MongoDB:', err));

// A. Web Pública Forestadent
app.use('/', require('./rutas/web'));

// B. Ecosistema Multi-Tenant Completo (Web + Panel + ERP + Finanzas/Portal + Comercial/Legal + Bodega + Webhook WA)
app.use('/', require('./rutas/clinicas_publico'));
app.use('/', require('./rutas/clinicas_panel'));

const rutasClinicasErp = require('./rutas/clinicas_erp');
app.use('/', rutasClinicasErp);
rutasClinicasErp.iniciarLimpiezaAutomaticaFotos();

app.use('/', require('./rutas/clinicas_portal'));
app.use('/', require('./rutas/clinicas_comercial'));
app.use('/', require('./rutas/clinicas_bodega'));
app.use('/', require('./rutas/webhook_clinicas'));

// C. Torre de Control Admin
app.use('/', require('./rutas/admin'));

// D. Bot WhatsApp Forestadent
app.use('/', require('./rutas/bot'));

app.listen(PORT, () => {
    console.log(`🚀 Servidor B2B de Forestadent corriendo en el puerto ${PORT}`);
});