const assert = require('assert');
const http = require('http');
const { createApp, resolveRoleFromEmail, haversineDistanceMeters } = require('../server');

// Minimal in-memory SQL mock simulating `users`, `lokasi_absen`, and `absensi`
function createMockPool() {
  const users = [];
  const lokasiAbsen = [
    {
      id: 1,
      nama_lokasi: 'SMAN 1 Dayeuhkolot',
      latitude: -6.9765,
      longitude: 107.6305,
      radius_meter: 50,
    },
  ];
  const absensi = [];
  const kelas = [
    { id: 1, nama_kelas: '10 A', jumlah_siswa: 32, ikon: 'cap' },
    { id: 2, nama_kelas: '10 B', jumlah_siswa: 34, ikon: 'sigma' },
    { id: 3, nama_kelas: '10 C', jumlah_siswa: 32, ikon: 'calc' },
    { id: 4, nama_kelas: '10 D', jumlah_siswa: 32, ikon: 'cap' },
  ];
  let nextId = 1;
  let nextAbsenId = 1;
  let nextKelasId = 5;

  return {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.startsWith('SELECT 1')) {
        return [[{ 1: 1 }]];
      }

      if (normalized.startsWith('SELECT id, is_verified FROM users WHERE email = ?')) {
        const email = params[0];
        const found = users.filter((u) => u.email === email).map((u) => ({ id: u.id, is_verified: u.is_verified }));
        return [found];
      }

      if (normalized.startsWith('INSERT INTO users')) {
        const [nama, email, password, role, kelas_id, otp_code] = params;
        users.push({
          id: nextId++,
          nama,
          email,
          password,
          role,
          kelas_id: kelas_id || null,
          otp_code,
          otp_expires_at: new Date(Date.now() + 5 * 60 * 1000),
          is_verified: 0,
        });
        return [{ affectedRows: 1 }];
      }

      if (normalized.startsWith('UPDATE users SET nama = ?, password = ?, role = ?, kelas_id = ?, otp_code = ?')) {
        const [nama, password, role, kelas_id, otp_code, _min, id] = params;
        const u = users.find((x) => x.id === id);
        if (u) {
          u.nama = nama;
          u.password = password;
          u.role = role;
          u.kelas_id = kelas_id || null;
          u.otp_code = otp_code;
          u.otp_expires_at = new Date(Date.now() + 5 * 60 * 1000);
        }
        return [{ affectedRows: u ? 1 : 0 }];
      }

      if (normalized.startsWith('UPDATE users SET kelas_id = ? WHERE id = ?')) {
        const [kelas_id, id] = params;
        const u = users.find((x) => x.id === id);
        if (u) u.kelas_id = kelas_id;
        return [{ affectedRows: u ? 1 : 0 }];
      }

      if (normalized.includes('FROM users WHERE email = ? LIMIT 1') && normalized.includes('not_expired')) {
        const email = params[0];
        const u = users.find((x) => x.email === email);
        if (!u) return [[]];
        return [[{
          id: u.id,
          nama: u.nama,
          email: u.email,
          role: u.role,
          otp_code: u.otp_code,
          is_verified: u.is_verified,
          not_expired: u.otp_expires_at && u.otp_expires_at.getTime() >= Date.now() ? 1 : 0,
        }]];
      }

      if (normalized.startsWith('UPDATE users SET otp_code = NULL, otp_expires_at = NULL, is_verified = 1')) {
        const [id] = params;
        const u = users.find((x) => x.id === id);
        if (u) {
          u.otp_code = null;
          u.otp_expires_at = null;
          u.is_verified = 1;
        }
        return [{ affectedRows: u ? 1 : 0 }];
      }

      if (normalized.startsWith('UPDATE users SET otp_code = ?, otp_expires_at = DATE_ADD')) {
        const [otp_code, _min, id] = params;
        const u = users.find((x) => x.id === id);
        if (u) {
          u.otp_code = otp_code;
          u.otp_expires_at = new Date(Date.now() + 5 * 60 * 1000);
        }
        return [{ affectedRows: u ? 1 : 0 }];
      }

      if (normalized.includes('WHERE (LOWER(email) = LOWER(?) OR LOWER(nama) = LOWER(?)) AND role = ?')) {
        const [id1, id2, role] = params;
        const found = users.filter(
          (u) =>
            u.role === role &&
            (u.email.toLowerCase() === id1.toLowerCase() || u.nama.toLowerCase() === id2.toLowerCase())
        );
        return [found];
      }

      if (normalized.includes('FROM lokasi_absen ORDER BY id ASC LIMIT 1')) {
        return [lokasiAbsen];
      }

      if (normalized.startsWith('INSERT INTO absensi')) {
        const [user_id, kelas_id, latitude, longitude, jarak_meter, status, keterangan] = params;
        absensi.push({
          id: nextAbsenId++,
          user_id,
          kelas_id: kelas_id || null,
          latitude,
          longitude,
          jarak_meter,
          status,
          keterangan,
          waktu_absen: new Date(),
        });
        return [{ affectedRows: 1 }];
      }

      if (normalized.includes('FROM absensi WHERE id = ? AND user_id = ? LIMIT 1')) {
        const [id, user_id] = params;
        const found = absensi.filter((a) => a.id === id && a.user_id === user_id);
        return [found];
      }

      if (normalized.includes('FROM absensi WHERE user_id = ? ORDER BY waktu_absen DESC LIMIT 50')) {
        const [user_id] = params;
        const found = absensi
          .filter((a) => a.user_id === user_id)
          .sort((a, b) => b.waktu_absen - a.waktu_absen);
        return [found];
      }

      if (normalized.includes('FROM absensi WHERE user_id = ?')) {
        const [user_id] = params;
        const today = new Date().toDateString();
        const found = absensi
          .filter((a) => a.user_id === user_id && a.status === 'hadir' && a.waktu_absen.toDateString() === today)
          .sort((a, b) => b.waktu_absen - a.waktu_absen)
          .slice(0, 1);
        return [found];
      }

      if (normalized.startsWith('SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas ORDER BY id ASC')) {
        return [kelas];
      }

      if (normalized.includes('FROM absensi a INNER JOIN users u ON u.id = a.user_id') && normalized.includes('GROUP BY')) {
        const counts = new Map();
        for (const a of absensi) {
          const u = users.find((x) => x.id === a.user_id);
          if (u && u.role === 'siswa' && a.status === 'hadir') {
            const kId = a.kelas_id || u.kelas_id || 1;
            if (!counts.has(kId)) counts.set(kId, new Set());
            counts.get(kId).add(u.id);
          }
        }
        return [Array.from(counts.entries()).map(([kelas_id, set]) => ({ kelas_id, hadir_count: set.size }))];
      }

      if (normalized.startsWith('SELECT id FROM kelas WHERE LOWER(nama_kelas) = LOWER(?) LIMIT 1')) {
        const [nama] = params;
        return [kelas.filter((k) => k.nama_kelas.toLowerCase() === nama.toLowerCase()).map((k) => ({ id: k.id }))];
      }

      if (normalized.startsWith('INSERT INTO kelas (nama_kelas, jumlah_siswa, ikon)')) {
        const [nama_kelas, jumlah_siswa, ikon] = params;
        const id = nextKelasId++;
        kelas.push({ id, nama_kelas, jumlah_siswa, ikon });
        return [{ insertId: id }];
      }

      if (normalized.startsWith('SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1')) {
        const [id] = params;
        return [kelas.filter((k) => k.id === id)];
      }

      if (normalized.includes('FROM absensi a INNER JOIN users u ON u.id = a.user_id WHERE u.role =') && normalized.includes('AS kelas_id')) {
        const rows = absensi
          .filter((a) => {
            const u = users.find((x) => x.id === a.user_id);
            return u && u.role === 'siswa';
          })
          .map((a) => {
            const u = users.find((x) => x.id === a.user_id);
            return { ...a, nama: u.nama, email: u.email, kelas_id: a.kelas_id || u.kelas_id || 1 };
          })
          .sort((a, b) => b.waktu_absen - a.waktu_absen);
        return [rows];
      }

      if (normalized.includes('FROM absensi a INNER JOIN users u ON u.id = a.user_id WHERE u.role =')) {
        const [kelasId] = params;
        const rows = absensi
          .filter((a) => {
            const u = users.find((x) => x.id === a.user_id);
            return u && u.role === 'siswa' && (a.kelas_id || u.kelas_id || 1) === kelasId && a.status === 'hadir';
          })
          .map((a) => {
            const u = users.find((x) => x.id === a.user_id);
            return { ...a, nama: u.nama, email: u.email };
          })
          .sort((a, b) => b.waktu_absen - a.waktu_absen);
        return [rows];
      }

      if (normalized.startsWith('UPDATE users SET nama = ? WHERE id = ?')) {
        const [nama, id] = params;
        const u = users.find((x) => x.id === id);
        if (u) u.nama = nama;
        return [{ affectedRows: u ? 1 : 0 }];
      }

      throw new Error('Unhandled SQL in mock: ' + normalized);
    },
    _users: users,
    _absensi: absensi,
  };
}

function request(port, method, path, body = null, cookies = '') {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(cookies ? { Cookie: cookies } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const data = buffer.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: data, buffer, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  // 1. Unit check for email suffix -> role resolution
  assert.strictEqual(resolveRoleFromEmail('alvi.siswa@email.com'), 'siswa');
  assert.strictEqual(resolveRoleFromEmail('budi.guru@email.com'), 'guru');
  assert.strictEqual(resolveRoleFromEmail('alvi@gmail.com'), null);
  assert.strictEqual(resolveRoleFromEmail('siswa@email.com'), null);

  const mockPool = createMockPool();
  const app = createApp(() => mockPool);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();

  try {
    // 2. Register fails with wrong email suffix
    const badReg = await request(port, 'POST', '/api/register', {
      nama: 'Alvi Muham',
      password: 'password123',
      email: 'alvi@gmail.com',
    });
    assert.strictEqual(badReg.status, 400);
    assert.strictEqual(badReg.json.success, false);

    // 3. Register Siswa succeeds and creates 6-digit OTP
    const siswaReg = await request(port, 'POST', '/api/register', {
      nama: 'Alvi Muham',
      password: 'password123',
      email: 'alvi.siswa@email.com',
    });
    assert.strictEqual(siswaReg.status, 201);
    assert.strictEqual(siswaReg.json.role, 'siswa');
    assert.match(siswaReg.json.otp_testing, /^\d{6}$/);

    // 4. Register Guru requires 1 kelas_id (10 A..10 D) and creates 6-digit OTP
    const guruNoKelas = await request(port, 'POST', '/api/register', {
      nama: 'Budi Santoso',
      password: 'password456',
      email: 'budi.guru@email.com',
    });
    assert.strictEqual(guruNoKelas.status, 400);

    const guruReg = await request(port, 'POST', '/api/register', {
      nama: 'Budi Santoso',
      password: 'password456',
      email: 'budi.guru@email.com',
      kelas_id: 1,
    });
    assert.strictEqual(guruReg.status, 201);
    assert.strictEqual(guruReg.json.role, 'guru');
    assert.strictEqual(guruReg.json.kelas_id, 1);
    assert.strictEqual(guruReg.json.nama_kelas, '10 A');
    assert.match(guruReg.json.otp_testing, /^\d{6}$/);

    // 5. Wrong OTP fails
    const badOtp = await request(port, 'POST', '/api/verify-otp', {
      email: 'alvi.siswa@email.com',
      otp_code: '000000',
    });
    assert.strictEqual(badOtp.status, 400);

    // 6. Resend OTP issues new 6-digit OTP
    const resend = await request(port, 'POST', '/api/resend-otp', {
      email: 'alvi.siswa@email.com',
    });
    assert.strictEqual(resend.status, 200);
    assert.match(resend.json.otp_testing, /^\d{6}$/);

    // 7. Verify OTP activates account & clears otp_code / otp_expires_at
    const okSiswaOtp = await request(port, 'POST', '/api/verify-otp', {
      email: 'alvi.siswa@email.com',
      otp_code: resend.json.otp_testing,
    });
    assert.strictEqual(okSiswaOtp.status, 200);
    assert.strictEqual(mockPool._users[0].is_verified, 1);
    assert.strictEqual(mockPool._users[0].otp_code, null);
    assert.strictEqual(mockPool._users[0].otp_expires_at, null);

    const okGuruOtp = await request(port, 'POST', '/api/verify-otp', {
      email: 'budi.guru@email.com',
      otp_code: guruReg.json.otp_testing,
    });
    assert.strictEqual(okGuruOtp.status, 200);

    // 8. Login fails with wrong role or missing kelas_id for guru
    const wrongRoleLogin = await request(port, 'POST', '/api/login', {
      identifier: 'Alvi Muham',
      password: 'password123',
      role: 'guru',
      kelas_id: 1,
    });
    assert.strictEqual(wrongRoleLogin.status, 401);

    const guruNoKelasLogin = await request(port, 'POST', '/api/login', {
      identifier: 'budi.guru@email.com',
      password: 'password456',
      role: 'guru',
    });
    assert.strictEqual(guruNoKelasLogin.status, 400);

    // Guru registered to 10 A cannot log in choosing 10 B (403 WRONG_CLASS)
    const guruWrongClassLogin = await request(port, 'POST', '/api/login', {
      identifier: 'budi.guru@email.com',
      password: 'password456',
      role: 'guru',
      kelas_id: 2,
    });
    assert.strictEqual(guruWrongClassLogin.status, 403);
    assert.strictEqual(guruWrongClassLogin.json.code, 'WRONG_CLASS');
    assert.strictEqual(guruWrongClassLogin.json.registered_nama_kelas, '10 A');
    assert.ok(guruWrongClassLogin.json.message.includes('10 A'));
    assert.ok(guruWrongClassLogin.json.message.includes('SMAN 1 Dayeuhkolot'));

    // 9. Login Siswa by username succeeds (no OTP)
    const siswaLogin = await request(port, 'POST', '/api/login', {
      identifier: 'Alvi Muham',
      password: 'password123',
      role: 'siswa',
    });
    assert.strictEqual(siswaLogin.status, 200);
    assert.strictEqual(siswaLogin.json.redirect, '/dashboard-siswa');
    const siswaCookie = siswaLogin.headers['set-cookie'][0].split(';')[0];

    // 10. Login Guru by email + kelas_id succeeds (no OTP) and keeps independent cookie
    const guruLogin = await request(port, 'POST', '/api/login', {
      identifier: 'budi.guru@email.com',
      password: 'password456',
      role: 'guru',
      kelas_id: 1,
    });
    assert.strictEqual(guruLogin.status, 200);
    assert.strictEqual(guruLogin.json.redirect, '/dashboard-guru');
    assert.strictEqual(guruLogin.json.user.kelas_id, 1);
    assert.strictEqual(guruLogin.json.user.nama_kelas, '10 A');
    const guruCookie = guruLogin.headers['set-cookie'][0].split(';')[0];

    const combinedCookies = `${siswaCookie}; ${guruCookie}`;

    // 11. Both dashboards & /api/me/* work simultaneously in 2 tabs
    const meSiswa = await request(port, 'GET', '/api/me/siswa', null, combinedCookies);
    const meGuru = await request(port, 'GET', '/api/me/guru', null, combinedCookies);
    assert.strictEqual(meSiswa.status, 200);
    assert.strictEqual(meSiswa.json.user.role, 'siswa');
    assert.strictEqual(meSiswa.json.todayStatus.status, 'Belum melakukan absen');
    assert.strictEqual(meGuru.status, 200);
    assert.strictEqual(meGuru.json.user.role, 'guru');
    assert.strictEqual(meGuru.json.todayStatus.badge, 'Menunggu');

    const dashSiswa = await request(port, 'GET', '/dashboard-siswa', null, combinedCookies);
    const dashGuru = await request(port, 'GET', '/dashboard-guru', null, combinedCookies);
    const gpsSiswa = await request(port, 'GET', '/aktifkan-lokasi?role=siswa', null, combinedCookies);
    const gpsGuru = await request(port, 'GET', '/aktifkan-lokasi?role=guru', null, combinedCookies);
    assert.strictEqual(dashSiswa.status, 200);
    assert.strictEqual(dashGuru.status, 200);
    assert.strictEqual(gpsSiswa.status, 200);
    assert.strictEqual(gpsGuru.status, 200);

    // 12. Logging out Siswa does NOT log out Guru
    await request(port, 'POST', '/api/logout/siswa', null, combinedCookies);
    const meSiswaAfter = await request(port, 'GET', '/api/me/siswa', null, guruCookie);
    const meGuruAfter = await request(port, 'GET', '/api/me/guru', null, guruCookie);
    assert.strictEqual(meSiswaAfter.status, 401);
    assert.strictEqual(meGuruAfter.status, 200);

    // 13. HTML pages & static assets load cleanly
    for (const page of [
      '/login',
      '/register',
      '/register-failed',
      '/register-success',
      '/verify-otp',
      '/login-success',
      '/login-failed',
      '/assets/styles.css',
      '/assets/app.js',
      '/assets/nav-drawer.js',
    ]) {
      const res = await request(port, 'GET', page);
      assert.strictEqual(res.status, 200, `Expected 200 for ${page}, got ${res.status}`);
    }

    // 14. Haversine accuracy + Geofence pages + 5 inside-50m presets
    assert.strictEqual(Math.round(haversineDistanceMeters(-6.9765, 107.6305, -6.9765, 107.6305)), 0);
    assert.ok(haversineDistanceMeters(-6.9765, 107.6305, -6.978, 107.6305) > 100);

    const zonaRes = await request(port, 'GET', '/api/lokasi-zona');
    assert.strictEqual(zonaRes.status, 200);
    assert.strictEqual(zonaRes.json.zona.nama_lokasi, 'SMAN 1 Dayeuhkolot');
    assert.strictEqual(zonaRes.json.zona.radius_meter, 50);
    assert.strictEqual(zonaRes.json.presets.length, 5);
    for (const p of zonaRes.json.presets) {
      assert.ok(p.jarak_meter >= 5 && p.jarak_meter <= 50, `Preset ${p.label} out of range: ${p.jarak_meter}`);
    }

    for (const page of [
      '/lokasi-anda?role=guru',
      '/memeriksa-lokasi?role=guru',
      '/berhasil-absen?role=guru',
      '/gagal-absen?role=guru',
      '/akun-saya?role=guru',
      '/riwayat-absensi?role=guru',
    ]) {
      const res = await request(port, 'GET', page, null, guruCookie);
      assert.strictEqual(res.status, 200, `Expected 200 for ${page}, got ${res.status}`);
    }

    // 15. Outside radius (> 50m, e.g. laptop GPS elsewhere) is rejected and does NOT record hadir
    const outsideRes = await request(
      port,
      'POST',
      '/api/absensi',
      { role: 'guru', latitude: -6.917464, longitude: 107.619123 },
      guruCookie
    );
    assert.strictEqual(outsideRes.status, 400);
    assert.strictEqual(outsideRes.json.outside_radius, true);
    assert.strictEqual(mockPool._absensi.length, 0);

    // 16. Inside radius (<= 50m) saves to absensi & updates /api/me/:role
    const firstPreset = zonaRes.json.presets[0];
    const insideRes = await request(
      port,
      'POST',
      '/api/absensi',
      { role: 'guru', latitude: firstPreset.latitude, longitude: firstPreset.longitude },
      guruCookie
    );
    assert.strictEqual(insideRes.status, 201);
    assert.strictEqual(insideRes.json.absensi.status, 'hadir');
    assert.strictEqual(insideRes.json.absensi.keterangan, 'Tepat Waktu');
    assert.ok(insideRes.json.absensi.jarak_meter <= 50);

    const meGuruUpdated = await request(port, 'GET', '/api/me/guru', null, guruCookie);
    assert.strictEqual(meGuruUpdated.status, 200);
    assert.strictEqual(meGuruUpdated.json.todayStatus.sudahAbsen, true);
    assert.strictEqual(meGuruUpdated.json.todayStatus.status, 'Sudah Melakukan Absensi');
    assert.strictEqual(meGuruUpdated.json.todayStatus.badge, 'Hadir');
    assert.strictEqual(meGuruUpdated.json.todayStatus.keterangan, 'Tepat Waktu');

    // 17. Riwayat Absensi (Page 12, 13, 14) & Akun Saya Profile Update
    const histRes = await request(port, 'GET', '/api/riwayat-absensi/guru', null, guruCookie);
    assert.strictEqual(histRes.status, 200);
    assert.strictEqual(histRes.json.items.length, 1);
    assert.strictEqual(histRes.json.items[0].lokasi, 'SMAN 1 Dayeuhkolot');
    assert.ok(histRes.json.items[0].iso_date);
    assert.ok(histRes.json.items[0].jam_hms);

    const detailRes = await request(port, 'GET', `/api/riwayat-absensi/guru/${histRes.json.items[0].id}`, null, guruCookie);
    assert.strictEqual(detailRes.status, 200);
    assert.strictEqual(detailRes.json.detail.lokasi, 'SMAN 1 Dayeuhkolot');

    for (const page of ['/rekap-kehadiran?role=guru', `/rincian-kehadiran?role=guru&id=${histRes.json.items[0].id}`]) {
      const r = await request(port, 'GET', page, null, guruCookie);
      assert.strictEqual(r.status, 200, `Expected 200 for ${page}`);
    }

    const profRes = await request(
      port,
      'PUT',
      '/api/profile/guru',
      { nama: 'Budi Santoso M.Pd', password: '' },
      guruCookie
    );
    assert.strictEqual(profRes.status, 200);
    assert.strictEqual(profRes.json.user.nama, 'Budi Santoso M.Pd');

    // 18. Guru Monitoring (1 Kelas Wali Kelas + Siswa Pilih Kelas + Isolasi 10 A vs 10 B)
    const kelasOptionsRes = await request(port, 'GET', '/api/kelas-options');
    assert.strictEqual(kelasOptionsRes.status, 200);
    assert.strictEqual(kelasOptionsRes.json.kelas.length, 4);
    assert.deepStrictEqual(
      kelasOptionsRes.json.kelas.map((k) => k.nama_kelas),
      ['10 A', '10 B', '10 C', '10 D']
    );

    const kelasList = await request(port, 'GET', '/api/kelas', null, guruCookie);
    assert.strictEqual(kelasList.status, 200);
    assert.strictEqual(kelasList.json.kelas.length, 1);
    assert.strictEqual(kelasList.json.kelas[0].nama_kelas, '10 A');

    for (const page of ['/daftar-kelas', '/rekap-absensi?kelas_id=1']) {
      const r = await request(port, 'GET', page, null, guruCookie);
      assert.strictEqual(r.status, 200, `Expected 200 for ${page}`);
    }

    // Siswa logs in on Tab 1 and checks in while Guru stays logged in on Tab 2
    const siswa2Login = await request(port, 'POST', '/api/login', {
      identifier: 'alvi.siswa@email.com',
      password: 'password123',
      role: 'siswa',
    });
    assert.strictEqual(siswa2Login.status, 200);
    const siswa2Cookie = siswa2Login.headers['set-cookie'][0].split(';')[0];
    const dualCookies = `${siswa2Cookie}; ${guruCookie}`;

    // Siswa check-in without kelas_id is rejected
    const siswaMissingKelas = await request(
      port,
      'POST',
      '/api/absensi',
      { role: 'siswa', latitude: firstPreset.latitude, longitude: firstPreset.longitude },
      dualCookies
    );
    assert.strictEqual(siswaMissingKelas.status, 400);

    // Siswa checks in for 10 A (kelas_id: 1)
    const siswaCheckIn = await request(
      port,
      'POST',
      '/api/absensi',
      { role: 'siswa', kelas_id: 1, latitude: firstPreset.latitude, longitude: firstPreset.longitude },
      dualCookies
    );
    assert.strictEqual(siswaCheckIn.status, 201);
    assert.strictEqual(siswaCheckIn.json.absensi.kelas_id, 1);
    assert.strictEqual(siswaCheckIn.json.absensi.nama_kelas, '10 A');

    // Siswa also checks in for 10 B (kelas_id: 2) -> must NOT leak into 10 A
    const siswaCheckIn10B = await request(
      port,
      'POST',
      '/api/absensi',
      { role: 'siswa', kelas_id: 2, latitude: firstPreset.latitude, longitude: firstPreset.longitude },
      dualCookies
    );
    assert.strictEqual(siswaCheckIn10B.status, 201);
    assert.strictEqual(siswaCheckIn10B.json.absensi.kelas_id, 2);
    assert.strictEqual(siswaCheckIn10B.json.absensi.nama_kelas, '10 B');

    const rekapKelas1 = await request(port, 'GET', '/api/kelas/1/absensi', null, dualCookies);
    assert.strictEqual(rekapKelas1.status, 200);
    assert.strictEqual(rekapKelas1.json.kelas.nama_kelas, '10 A');
    assert.strictEqual(rekapKelas1.json.summary.siswa_hadir, 1);
    assert.strictEqual(rekapKelas1.json.items.length, 1);
    assert.strictEqual(rekapKelas1.json.items[0].nama, 'Alvi Muham');
    assert.strictEqual(rekapKelas1.json.items[0].lokasi, 'SMAN 1 Dayeuhkolot');

    // Guru 10 A cannot access 10 B recap (403)
    const forbidden10B = await request(port, 'GET', '/api/kelas/2/absensi', null, guruCookie);
    assert.strictEqual(forbidden10B.status, 403);

    // Siswa also views Page 12, 13, 14
    const siswaHist = await request(port, 'GET', '/api/riwayat-absensi/siswa', null, dualCookies);
    assert.strictEqual(siswaHist.status, 200);
    assert.strictEqual(siswaHist.json.items.length, 2);
    const siswaDetailPage = await request(
      port,
      'GET',
      `/rincian-kehadiran?role=siswa&id=${siswaHist.json.items[0].id}`,
      null,
      dualCookies
    );
    assert.strictEqual(siswaDetailPage.status, 200);

    // 19. Guru Laporan Kehadiran & Cetak Laporan (Auth, Data, PDF, XLSX, CSV)
    const unauthLap = await request(port, 'GET', '/api/guru/laporan-kehadiran');
    assert.strictEqual(unauthLap.status, 401);
    const unauthPage = await request(port, 'GET', '/laporan-kehadiran');
    assert.strictEqual(unauthPage.status, 302);

    for (const page of ['/laporan-kehadiran', '/cetak-laporan']) {
      const r = await request(port, 'GET', page, null, guruCookie);
      assert.strictEqual(r.status, 200, `Expected 200 for ${page}`);
    }

    for (const rng of ['hari', 'minggu', 'bulan']) {
      const lapRes = await request(port, 'GET', `/api/guru/laporan-kehadiran?range=${rng}`, null, guruCookie);
      assert.strictEqual(lapRes.status, 200);
      assert.strictEqual(lapRes.json.sekolah, 'SMAN 1 Dayeuhkolot');
      assert.strictEqual(lapRes.json.summary.total_log, 1);
      assert.ok(lapRes.json.summary.tingkat_hadir > 0);
      assert.strictEqual(lapRes.json.riwayat_dokumen.length, 3);
      assert.strictEqual(lapRes.json.riwayat_dokumen[0].filename, 'Laporan_Mei_9.pdf');
      assert.strictEqual(lapRes.json.riwayat_dokumen[1].filename, 'Rekap_Kehadiran_W4.xlsx');
      assert.strictEqual(lapRes.json.riwayat_dokumen[2].filename, 'Laporan_Mei_2.pdf');
    }

    const metaRes = await request(port, 'GET', '/api/guru/cetak-laporan/meta', null, guruCookie);
    assert.strictEqual(metaRes.status, 200);
    assert.strictEqual(metaRes.json.guru.email, 'budi.guru@email.com');
    assert.strictEqual(metaRes.json.sekolah.nama_lokasi, 'SMAN 1 Dayeuhkolot');
    assert.ok(metaRes.json.kelas.length >= 3);
    assert.ok(metaRes.json.jenjang_list.length >= 1);

    const pdfRes = await request(
      port,
      'GET',
      '/api/guru/cetak-laporan/download?format=pdf&filter=kelas&kelas_id=1',
      null,
      guruCookie
    );
    assert.strictEqual(pdfRes.status, 200);
    assert.strictEqual(pdfRes.headers['content-type'], 'application/pdf');
    assert.ok(pdfRes.headers['x-report-filename'].endsWith('.pdf'));
    assert.strictEqual(pdfRes.headers['x-report-row-count'], '1');
    assert.ok(pdfRes.buffer.slice(0, 8).toString('latin1').startsWith('%PDF-1.4'));
    assert.ok(pdfRes.buffer.toString('latin1').includes('SMAN 1 DAYEUHKOLOT'));
    assert.ok(pdfRes.buffer.toString('latin1').trim().endsWith('%%EOF'));

    const xlsxRes = await request(
      port,
      'GET',
      '/api/guru/cetak-laporan/download?format=xlsx&filter=sekolah',
      null,
      guruCookie
    );
    assert.strictEqual(xlsxRes.status, 200);
    assert.strictEqual(
      xlsxRes.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    assert.ok(xlsxRes.headers['x-report-filename'].endsWith('.xlsx'));
    assert.strictEqual(xlsxRes.headers['x-report-row-count'], '2');
    // PKZIP magic bytes PK\x03\x04
    assert.strictEqual(xlsxRes.buffer[0], 0x50);
    assert.strictEqual(xlsxRes.buffer[1], 0x4b);
    assert.strictEqual(xlsxRes.buffer[2], 0x03);
    assert.strictEqual(xlsxRes.buffer[3], 0x04);

    const csvRes = await request(
      port,
      'GET',
      '/api/guru/cetak-laporan/download?format=csv&filter=jenjang&jenjang=10',
      null,
      guruCookie
    );
    assert.strictEqual(csvRes.status, 200);
    assert.ok(csvRes.body.includes('Alvi Muham'));
    assert.ok(csvRes.body.includes('SMAN 1 Dayeuhkolot'));

    const previewRes = await request(
      port,
      'GET',
      '/api/guru/cetak-laporan/download?format=xlsx&filter=sekolah&preview=json',
      null,
      guruCookie
    );
    assert.strictEqual(previewRes.status, 200);
    assert.strictEqual(previewRes.json.success, true);
    assert.strictEqual(previewRes.json.schoolName, 'SMAN 1 Dayeuhkolot');
    assert.strictEqual(previewRes.json.rows.length, 2);

    const cetakHtmlRes = await request(port, 'GET', '/cetak-laporan', null, guruCookie);
    assert.strictEqual(cetakHtmlRes.status, 200);
    assert.ok(cetakHtmlRes.body.includes('FILE BERHASIL DIUNDUH'));
    assert.ok(cetakHtmlRes.body.includes('Tersimpan'));
    assert.ok(cetakHtmlRes.body.includes('Buka File'));
    assert.ok(cetakHtmlRes.body.includes('SMAN 1 Dayeuhkolot'));
    assert.ok(!cetakHtmlRes.body.includes('SMAN 1 Bandung'));

    // 20. Lokasi Anda UI: Demo panel hidden, class selector & Jihan/Fafa preset mapping intact
    const lokasiRes = await request(port, 'GET', '/lokasi-anda?role=siswa', null, siswa2Cookie);
    assert.strictEqual(lokasiRes.status, 200);
    assert.ok(lokasiRes.body.includes('class="demo-panel-card" style="display:none;"'));
    assert.ok(lokasiRes.body.includes('Pilih Kelas Anda (Wajib)'));
    assert.ok(lokasiRes.body.includes('isJihanAccount'));
    assert.ok(lokasiRes.body.includes('isFafaAccount'));
    assert.ok(lokasiRes.body.includes('SMAN 1 Dayeuhkolot'));

    // Guru 10 A cannot download Per Kelas report for 10 B (403)
    const forbiddenReport10B = await request(
      port,
      'GET',
      '/api/guru/cetak-laporan/download?format=pdf&filter=kelas&kelas_id=2',
      null,
      guruCookie
    );
    assert.strictEqual(forbiddenReport10B.status, 403);

    // Register & verify Jaka as Wali Kelas 10 B -> cannot login to 10 A, can login to 10 B and see 10 B attendance
    const jakaReg = await request(port, 'POST', '/api/register', {
      nama: 'Jaka Ahmad',
      password: 'password789',
      email: 'jaka.guru@email.com',
      kelas_id: 2,
    });
    assert.strictEqual(jakaReg.status, 201);
    const jakaOtp = await request(port, 'POST', '/api/verify-otp', {
      email: 'jaka.guru@email.com',
      otp_code: jakaReg.json.otp_testing,
    });
    assert.strictEqual(jakaOtp.status, 200);

    const jakaWrong = await request(port, 'POST', '/api/login', {
      identifier: 'jaka.guru@email.com',
      password: 'password789',
      role: 'guru',
      kelas_id: 1,
    });
    assert.strictEqual(jakaWrong.status, 403);
    assert.strictEqual(jakaWrong.json.code, 'WRONG_CLASS');
    assert.strictEqual(jakaWrong.json.registered_nama_kelas, '10 B');

    const jakaLogin = await request(port, 'POST', '/api/login', {
      identifier: 'jaka.guru@email.com',
      password: 'password789',
      role: 'guru',
      kelas_id: 2,
    });
    assert.strictEqual(jakaLogin.status, 200);
    const jakaCookie = jakaLogin.headers['set-cookie'][0].split(';')[0];
    const rekapKelas10B = await request(port, 'GET', '/api/kelas/2/absensi', null, jakaCookie);
    assert.strictEqual(rekapKelas10B.status, 200);
    assert.strictEqual(rekapKelas10B.json.kelas.nama_kelas, '10 B');
    assert.strictEqual(rekapKelas10B.json.items.length, 1);

    console.log('ALL TESTS PASSED (20/20 scenarios)');
  } finally {
    server.close();
  }
})();
