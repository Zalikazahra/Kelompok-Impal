(function () {
  window.initTracelySidebar = function ({ role, activeKey, user, toggleBtnId }) {
    const safeRole = role === 'guru' ? 'guru' : 'siswa';
    const roleLabel = safeRole === 'guru' ? 'Guru' : 'Siswa';
    const dashboardHref = safeRole === 'guru' ? '/dashboard-guru' : '/dashboard-siswa';

    // Hapus drawer lama jika sudah ada
    const oldBackdrop = document.getElementById('tracely-sidebar-backdrop');
    const oldDrawer = document.getElementById('tracely-sidebar-drawer');
    if (oldBackdrop) oldBackdrop.remove();
    if (oldDrawer) oldDrawer.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'tracely-sidebar-backdrop';
    backdrop.className = 'sidebar-backdrop';

    const drawer = document.createElement('aside');
    drawer.id = 'tracely-sidebar-drawer';
    drawer.className = safeRole === 'guru' ? 'sidebar-drawer sidebar-drawer-guru' : 'sidebar-drawer';
    drawer.setAttribute('aria-label', 'Menu Navigasi Utama');

    if (safeRole === 'guru') {
      drawer.innerHTML = `
        <div class="guru-drawer-profile-card">
          <div class="guru-drawer-avatar">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </div>
          <div class="guru-drawer-profile-text">
            <div class="guru-drawer-name" id="sidebar-user-name"></div>
            <div class="guru-drawer-role">Guru</div>
          </div>
        </div>

        <div class="guru-drawer-section-label">NAVIGASI UTAMA</div>
        <nav class="guru-drawer-nav">
          <a href="/laporan-kehadiran" class="guru-drawer-item ${activeKey === 'laporan' ? 'active' : ''}" id="guru-nav-laporan">
            <span class="guru-drawer-item-left">
              <span class="guru-drawer-icon">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="2" />
                  <path d="M9 17c.5-1.5 5.5-1.5 6 0" />
                </svg>
              </span>
              <span class="guru-drawer-item-title">Laporan Kehadiran</span>
            </span>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#6b7280" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </a>

          <button type="button" class="guru-drawer-item" id="sidebar-logout-btn">
            <span class="guru-drawer-item-left">
              <span class="guru-drawer-icon">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </span>
              <span class="guru-drawer-item-title">Logout</span>
            </span>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#6b7280" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </nav>
      `;

      document.body.appendChild(backdrop);
      document.body.appendChild(drawer);

      document.getElementById('sidebar-user-name').textContent = (user && user.nama) || 'Guru';
      const roleEl = drawer.querySelector('.guru-drawer-role');
      if (roleEl && user && user.nama_kelas) {
        roleEl.textContent = `Guru • Wali Kelas ${user.nama_kelas}`;
      }

      function openDrawer() {
        backdrop.classList.add('open');
        drawer.classList.add('open');
      }

      function closeDrawer() {
        backdrop.classList.remove('open');
        drawer.classList.remove('open');
      }

      const toggleBtn = document.getElementById(toggleBtnId || 'menu-toggle-btn');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openDrawer();
        });
      }

      backdrop.addEventListener('click', closeDrawer);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && drawer.classList.contains('open')) {
          closeDrawer();
        }
      });

      document.getElementById('sidebar-logout-btn').addEventListener('click', async () => {
        await fetch('/api/logout/guru', { method: 'POST' });
        window.location.href = '/login?role=guru';
      });
      return;
    }

    const menuItems = [
      {
        key: 'dashboard',
        title: 'Dashboard Utama',
        desc: 'Ringkasan status & absen',
        href: dashboardHref,
        icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
      },
      ...(safeRole === 'guru'
        ? [
            {
              key: 'monitoring',
              title: 'Daftar Kelas & Monitoring',
              desc: 'Rekap kehadiran siswa per kelas',
              href: '/daftar-kelas',
              icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`,
            },
          ]
        : []),
      {
        key: 'akun',
        title: 'Akun Saya',
        desc: 'Kelola data pribadi & profil',
        href: `/akun-saya?role=${safeRole}`,
        icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
      },
      {
        key: 'riwayat',
        title: 'Riwayat Absensi',
        desc: 'Rekap kehadiran & jam masuk',
        href: `/riwayat-absensi?role=${safeRole}`,
        icon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
      },
    ];

    const menuHtml = menuItems
      .map(
        (item) => `
        <a href="${item.href}" class="sidebar-menu-item ${activeKey === item.key ? 'active' : ''}">
          <span class="sidebar-menu-left">
            <span class="sidebar-menu-icon">${item.icon}</span>
            <span>
              <div class="sidebar-menu-title">${item.title}</div>
              <div class="sidebar-menu-desc">${item.desc}</div>
            </span>
          </span>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="${activeKey === item.key ? '#be123c' : '#9ca3af'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </a>`
      )
      .join('');

    drawer.innerHTML = `
      <div class="sidebar-header">
        <div class="sidebar-brand-wrap">
          <div class="sidebar-logo-sq">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/>
            </svg>
          </div>
          <div>
            <div class="sidebar-brand-title">Absensi GPS</div>
            <div class="sidebar-brand-sub">Portal Presensi ${roleLabel}</div>
          </div>
        </div>
        <button type="button" class="sidebar-close-btn" id="sidebar-close-btn" aria-label="Tutup menu">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <div class="sidebar-profile-card">
        <div class="sidebar-avatar">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 12c2.7 0 4.8-2.1 4.8-4.8S14.7 2.4 12 2.4 7.2 4.5 7.2 7.2 9.3 12 12 12zm0 2.4c-3.2 0-9.6 1.6-9.6 4.8v2.4h19.2v-2.4c0-3.2-6.4-4.8-9.6-4.8z"/>
          </svg>
          <span class="sidebar-avatar-dot"></span>
        </div>
        <div>
          <div class="sidebar-profile-name" id="sidebar-user-name"></div>
          <div class="sidebar-profile-meta">
            <span class="sidebar-role-chip">${roleLabel}</span>
            <span class="sidebar-active-text">Aktif</span>
          </div>
        </div>
      </div>

      <div class="sidebar-section-label">MENU UTAMA</div>
      <nav class="sidebar-menu-list">
        ${menuHtml}
      </nav>

      <button type="button" class="sidebar-footer-logout" id="sidebar-logout-btn">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
        Keluar Akun (Logout)
      </button>
    `;

    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    document.getElementById('sidebar-user-name').textContent = (user && user.nama) || roleLabel;

    function openDrawer() {
      backdrop.classList.add('open');
      drawer.classList.add('open');
    }

    function closeDrawer() {
      backdrop.classList.remove('open');
      drawer.classList.remove('open');
    }

    const toggleBtn = document.getElementById(toggleBtnId || 'menu-toggle-btn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDrawer();
      });
    }

    document.getElementById('sidebar-close-btn').addEventListener('click', closeDrawer);
    backdrop.addEventListener('click', closeDrawer);

    document.getElementById('sidebar-logout-btn').addEventListener('click', async () => {
      await fetch(`/api/logout/${safeRole}`, { method: 'POST' });
      window.location.href = `/login?role=${safeRole}`;
    });
  };
})();
