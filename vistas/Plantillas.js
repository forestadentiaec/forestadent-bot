const htmlHead = `
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<script src="https://cdn.tailwindcss.com"></script>
<script>
    tailwind.config = {
        theme: {
            extend: {
                colors: {
                    forestaBlack: '#0F172A',
                    forestaDark: '#0B1120',
                    forestaGold: '#C5A059'
                }
            }
        }
    }
</script>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
    body {
        font-family: 'Inter', sans-serif;
        background-color: #F1F5F9;
        color: #0F172A;
    }
    .sidebar-scroll::-webkit-scrollbar { width: 5px; }
    .sidebar-scroll::-webkit-scrollbar-thumb { background-color: rgba(255, 255, 255, 0.16); border-radius: 9999px; }
    @media print {
        body { background: #ffffff !important; padding: 0 !important; }
        .hide-on-print { display: none !important; }
    }
</style>
`;

const menuNavegacion = `
<style>
    @media (min-width: 1024px) {
        body {
            padding-left: 17.5rem !important;
            padding-right: 1.75rem !important;
            padding-top: 1.75rem !important;
            padding-bottom: 2.5rem !important;
        }
    }
    @media (max-width: 1023px) {
        body {
            padding-top: 4.75rem !important;
            padding-left: 1rem !important;
            padding-right: 1rem !important;
            padding-bottom: 2rem !important;
        }
    }
    @media print {
        body {
            padding: 0 !important;
        }
    }
</style>

<!-- Barra superior fija en móvil y tablet -->
<header class="lg:hidden fixed top-0 left-0 right-0 bg-forestaDark text-white px-4 py-2.5 flex items-center justify-between border-b-2 border-forestaGold z-40 shadow-lg hide-on-print">
    <div class="flex items-center gap-3 min-w-0">
        <img src="/logo-forestadent-fondo-negro.png" alt="Forestadent" class="h-9 w-auto object-contain flex-shrink-0" onerror="this.style.display='none'">
        <div class="truncate border-l border-white/15 pl-3">
            <p class="text-xs font-extrabold uppercase tracking-[0.14em] leading-tight truncate text-white">Forestadent</p>
            <p class="text-[10px] text-forestaGold font-bold uppercase tracking-widest">Torre de Control</p>
        </div>
    </div>
    <div class="flex items-center gap-2 flex-shrink-0">
        <a href="/logout" onclick="return confirm('¿Deseas cerrar la sesión de la Torre de Control?');" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-red-600/90 hover:bg-red-600 text-white transition">
            Salir
        </a>
        <button type="button" id="btnSidebarMovil" onclick="toggleSidebarMovil()" aria-label="Abrir menú lateral" class="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"></path>
            </svg>
        </button>
    </div>
</header>

<!-- Fondo oscuro en móvil al abrir el menú -->
<div id="backdropSidebar" onclick="toggleSidebarMovil()" class="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-40 hidden lg:hidden hide-on-print"></div>

<!-- Barra Lateral Fija (Sidebar) -->
<aside id="sidebarTorre" class="fixed top-0 left-0 h-screen w-64 bg-forestaDark text-white border-r border-white/10 z-50 flex flex-col justify-between transform -translate-x-full lg:translate-x-0 transition-transform duration-200 ease-out shadow-2xl hide-on-print">
    <!-- Cabecera de Marca (Integrada sobre fondo oscuro) -->
    <div class="p-4 border-b border-white/10">
        <div class="flex items-center justify-between gap-2 px-1 py-2 mb-2.5 rounded-xl bg-white/[0.04] border border-white/10">
            <div class="flex items-center gap-3 min-w-0 pl-1.5">
                <img src="/logo-forestadent-fondo-negro.png" alt="Forestadent Ecuador" class="h-10 w-auto object-contain flex-shrink-0" onerror="this.style.display='none'">
                <div class="min-w-0">
                    <p class="text-sm font-extrabold tracking-[0.15em] text-white leading-none truncate">FORESTADENT</p>
                    <p class="text-[9px] font-bold uppercase tracking-[0.18em] text-forestaGold mt-1 truncate">German Precision</p>
                </div>
            </div>
            <button type="button" onclick="toggleSidebarMovil()" class="lg:hidden text-slate-400 hover:text-white p-1 text-base flex-shrink-0" aria-label="Cerrar menú">✕</button>
        </div>
        <div class="px-1">
            <p class="text-[11px] font-extrabold uppercase tracking-wider text-slate-200">Torre de Control</p>
            <p class="text-[10px] font-bold uppercase tracking-widest text-forestaGold mt-0.5">Forestadent B2B Ecuador</p>
        </div>
    </div>

    <!-- Menú Principal -->
    <nav id="menuPrincipal" class="flex-1 overflow-y-auto sidebar-scroll px-3 py-4 space-y-1 text-xs font-semibold">
        <p class="px-3 pb-1.5 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">Gestión Comercial</p>
        <a href="/admin/dashboard" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-slate-300 hover:bg-white/10 hover:text-white transition">
            <span class="text-sm">📊</span><span>Dashboard</span>
        </a>
        <a href="/admin" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-slate-300 hover:bg-white/10 hover:text-white transition">
            <span class="text-sm">📦</span><span>Pedidos</span>
        </a>
        <a href="/admin/clientes" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-slate-300 hover:bg-white/10 hover:text-white transition">
            <span class="text-sm">👥</span><span>CRM Doctores</span>
        </a>
        <a href="/admin/clinicas" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-amber-300 hover:bg-amber-500/15 hover:text-amber-200 transition">
            <span class="text-sm">🏥</span><span>Clínicas IA</span>
        </a>

        <p class="px-3 pt-5 pb-1.5 text-[10px] font-extrabold uppercase tracking-widest text-slate-400">Inteligencia & Stock</p>
        <a href="/admin/bi" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-purple-300 hover:bg-purple-500/15 hover:text-purple-200 transition">
            <span class="text-sm">📈</span><span>BI & Pedidos IA</span>
        </a>
        <a href="/admin/inventario" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sky-300 hover:bg-sky-500/15 hover:text-sky-200 transition">
            <span class="text-sm">📋</span><span>Inventario IA</span>
        </a>
        <a href="/admin/catalogo" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-slate-300 hover:bg-white/10 hover:text-white transition">
            <span class="text-sm">⚙️</span><span>Catálogo</span>
        </a>
        <a href="/admin/broadcast" class="nav-item flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-emerald-300 hover:bg-emerald-500/15 hover:text-emerald-200 transition">
            <span class="text-sm">📢</span><span>Broadcast</span>
        </a>
    </nav>

    <!-- Perfil y Cerrar Sesión -->
    <div class="p-4 border-t border-white/10 bg-black/25 space-y-3">
        <div class="flex items-center justify-between px-1">
            <div class="flex items-center gap-2.5 min-w-0">
                <div class="w-8 h-8 rounded-full bg-forestaGold/20 border border-forestaGold/50 text-forestaGold font-extrabold text-xs flex items-center justify-center flex-shrink-0">
                    NB
                </div>
                <div class="truncate">
                    <p class="text-xs font-bold text-white leading-tight truncate">Super Admin</p>
                    <p class="text-[10px] text-emerald-400 font-semibold flex items-center gap-1">
                        <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block"></span> En línea
                    </p>
                </div>
            </div>
            <a href="/" target="_blank" title="Ver Landing Pública" class="text-[11px] text-slate-400 hover:text-forestaGold font-bold transition">Web ↗</a>
        </div>
        <a href="/logout" onclick="return confirm('¿Deseas cerrar la sesión de la Torre de Control?');" class="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-extrabold uppercase tracking-wider bg-red-500/15 hover:bg-red-600 text-red-200 hover:text-white border border-red-500/30 transition">
            <span>🚪</span><span>Cerrar sesión</span>
        </a>
    </div>
</aside>

<script>
    function toggleSidebarMovil() {
        const sb = document.getElementById('sidebarTorre');
        const bd = document.getElementById('backdropSidebar');
        if (!sb || !bd) return;
        const estaOculto = sb.classList.contains('-translate-x-full');
        sb.classList.toggle('-translate-x-full', !estaOculto);
        bd.classList.toggle('hidden', !estaOculto);
    }

    document.addEventListener('DOMContentLoaded', () => {
        const currentPath = window.location.pathname;
        const links = document.querySelectorAll('#menuPrincipal a.nav-item');

        links.forEach(link => {
            const href = link.getAttribute('href');
            const esActivo = href === currentPath || (href !== '/admin' && currentPath.startsWith(href + '/'));
            if (esActivo) {
                link.classList.remove(
                    'text-slate-300', 'text-amber-300', 'text-purple-300', 'text-emerald-300', 'text-sky-300',
                    'hover:bg-white/10', 'hover:bg-amber-500/15', 'hover:bg-purple-500/15', 'hover:bg-emerald-500/15', 'hover:bg-sky-500/15',
                    'hover:text-white', 'hover:text-amber-200', 'hover:text-purple-200', 'hover:text-emerald-200', 'hover:text-sky-200'
                );
                link.classList.add('bg-forestaGold', 'text-forestaDark', 'font-extrabold', 'shadow-md');
            }
        });
    });
</script>
`;

module.exports = { htmlHead, menuNavegacion };
