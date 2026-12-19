const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const { initDb, ensurePool, dbConfig, defaultZonaConfig } = require('./db');
const {
  buildSha256Metadata,
  buildAttendancePdf,
  buildAttendanceXlsx,
  buildAttendanceCsv,
} = require('./report-generator');

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || 'tracely-presensi-gps-secret-2026';
const OTP_TTL_MINUTES = 5;

const COOKIE_BY_ROLE = {
  siswa: 'tracely_siswa_token',
  guru: 'tracely_guru_token',
};

const DASHBOARD_BY_ROLE = {
  siswa: '/dashboard-siswa',
  guru: '/dashboard-guru',
};

function resolveRoleFromEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (/^[^\s@]+\.siswa@email\.com$/i.test(normalized)) {
    return 'siswa';
  }
  if (/^[^\s@]+\.guru@email\.com$/i.test(normalized)) {
    return 'guru';
  }
  return null;
}

function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function signToken(payload) {
  const data = {
    ...payload,
    exp: Date.now() + 12 * 60 * 60 * 1000, // 12 jam
  };
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token, expectedRole) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const [encoded, sig] = token.split('.');
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!data || data.exp < Date.now() || data.role !== expectedRole) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function verifyPassword(plain, stored) {
  if (!stored) return false;
  if (/^\$2[aby]\$/.test(stored)) {
    return bcrypt.compare(plain, stored);
  }
  return plain === stored;
}

function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function formatWaktuWib(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];

  // Gunakan waktu lokal Asia/Jakarta jika didukung, fallback ke lokal sistem
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(dt);

  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  const wibDate = new Date(
    Number(get('year')),
    Number(get('month')) - 1,
    Number(get('day'))
  );
  const dayName = days[wibDate.getDay()];
  const monthName = months[Number(get('month')) - 1];
  const hh = get('hour');
  const mm = get('minute');
  const ss = get('second');

  const shortYear = String(get('year')).slice(-2);
  const dd = String(get('day')).padStart(2, '0');
  const mmNum = String(get('month')).padStart(2, '0');

  return {
    tanggalLabel: `${dayName}, ${Number(get('day'))} ${monthName} ${get('year')}`,
    shortDate: `${Number(get('day'))}/${Number(get('month'))}/${shortYear}`,
    slashFull: `${dd}/${mmNum}/${get('year')}`,
    slashShort: `${dd}/${Number(get('month'))}/${shortYear}`,
    isoDate: `${get('year')}-${mmNum}-${dd}`,
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hms: `${hh}:${mm}:${ss}`,
    jamWib: `${hh}:${mm}:${ss} WIB`,
    jamMasuk: `${hh}.${mm}`,
  };
}

const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

function extractJenjang(namaKelas) {
  const s = String(namaKelas || '').toUpperCase();
  if (/\bXII\b|\b12\b/.test(s)) return '12';
  if (/\bXI\b|\b11\b/.test(s)) return '11';
  if (/\bX\b|\b10\b/.test(s)) return '10';
  return 'Lainnya';
}

function getWibCalendarRange(rangeKey) {
  const nowWib = formatWaktuWib(new Date());
  const y = nowWib.year;
  const m = nowWib.month;
  const d = nowWib.day;
  const pad = (n) => String(n).padStart(2, '0');
  const toIso = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;

  if (rangeKey === 'hari') {
    return {
      range: 'hari',
      startIso: nowWib.isoDate,
      endIso: nowWib.isoDate,
      periodeLabel: `${d} ${MONTHS_ID[m - 1]} ${y}`,
    };
  }

  if (rangeKey === 'minggu') {
    const endUtc = new Date(Date.UTC(y, m - 1, d));
    const startUtc = new Date(Date.UTC(y, m - 1, d - 6));
    const sDay = startUtc.getUTCDate();
    const sMonth = startUtc.getUTCMonth() + 1;
    const sYear = startUtc.getUTCFullYear();
    const label =
      sMonth === m && sYear === y
        ? `${sDay}–${d} ${MONTHS_ID[m - 1]} ${y}`
        : `${sDay} ${MONTHS_ID[sMonth - 1].slice(0, 3)}–${d} ${MONTHS_ID[m - 1].slice(0, 3)} ${y}`;
    return {
      range: 'minggu',
      startIso: toIso(startUtc),
      endIso: toIso(endUtc),
      periodeLabel: label,
    };
  }

  // Default: 'bulan'
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    range: 'bulan',
    startIso: `${y}-${pad(m)}-01`,
    endIso: `${y}-${pad(m)}-${pad(lastDay)}`,
    periodeLabel: `1–${lastDay} ${MONTHS_ID[m - 1]} ${y}`,
  };
}

function formatPeriodeCustom(dariIso, sampaiIso) {
  if (!dariIso && !sampaiIso) return 'Semua Periode';
  const fmt = (iso) => {
    const [yy, mm, dd] = String(iso || '').split('-').map(Number);
    if (!yy || !mm || !dd) return iso;
    return `${dd} ${MONTHS_ID[mm - 1]} ${yy}`;
  };
  if (dariIso && sampaiIso) {
    return dariIso === sampaiIso ? fmt(dariIso) : `${fmt(dariIso)} - ${fmt(sampaiIso)}`;
  }
  return dariIso ? `Sejak ${fmt(dariIso)}` : `Sampai ${fmt(sampaiIso)}`;
}

async function fetchSiswaAttendanceDataset(pool) {
  const [zonaRows] = await pool.query(
    'SELECT id, nama_lokasi, latitude, longitude, radius_meter FROM lokasi_absen ORDER BY id ASC LIMIT 1'
  );
  const zona =
    zonaRows.length > 0
      ? {
          nama_lokasi: zonaRows[0].nama_lokasi || 'SMAN 1 Dayeuhkolot',
          radius_meter: Number(zonaRows[0].radius_meter) || 50,
        }
      : {
          nama_lokasi: defaultZonaConfig.nama_lokasi,
          radius_meter: defaultZonaConfig.radius_meter,
        };

  const [kelasRows] = await pool.query(
    'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas ORDER BY id ASC'
  );
  const kelasMap = new Map(
    kelasRows.map((k) => [
      Number(k.id),
      {
        id: Number(k.id),
        nama_kelas: k.nama_kelas,
        jumlah_siswa: Number(k.jumlah_siswa) || 32,
        jenjang: extractJenjang(k.nama_kelas),
      },
    ])
  );

  const [rows] = await pool.query(
    `SELECT a.id, a.user_id, a.latitude, a.longitude, a.jarak_meter, a.status, a.keterangan, a.waktu_absen,
            u.nama, u.email, COALESCE(a.kelas_id, u.kelas_id, 1) AS kelas_id
     FROM absensi a
     INNER JOIN users u ON u.id = a.user_id
     WHERE u.role = 'siswa'
     ORDER BY a.waktu_absen DESC`
  );

  const records = rows.map((row) => {
    const f = formatWaktuWib(row.waktu_absen);
    const kelasInfo = kelasMap.get(Number(row.kelas_id || 1)) || {
      id: Number(row.kelas_id || 1),
      nama_kelas: '10 A',
      jumlah_siswa: 32,
      jenjang: '10',
    };
    return {
      id: row.id,
      user_id: row.user_id,
      nama: row.nama,
      email: row.email,
      kelas_id: kelasInfo.id,
      nama_kelas: kelasInfo.nama_kelas,
      jenjang: kelasInfo.jenjang,
      iso_date: f.isoDate,
      tanggal: f.tanggalLabel,
      tanggal_slash_full: f.slashFull,
      jam_masuk: f.jamMasuk,
      jam_wib: f.jamWib,
      lokasi: zona.nama_lokasi,
      jarak_meter: Number(row.jarak_meter || 0),
      latitude: row.latitude,
      longitude: row.longitude,
      status: row.status || 'hadir',
      keterangan: row.keterangan || 'Tepat Waktu',
    };
  });

  return { zona, kelasList: Array.from(kelasMap.values()), records };
}

function summarizeAttendanceRecords(records, totalSiswa) {
  const totalLog = records.length;
  const hadirRecords = records.filter((r) => r.status === 'hadir');
  const uniqueUsers = new Set(hadirRecords.map((r) => r.user_id));
  const uniqueUserDays = new Set(hadirRecords.map((r) => `${r.user_id}:${r.iso_date}`));
  const distinctDays = new Set(hadirRecords.map((r) => r.iso_date));
  const denomSiswa = Math.max(1, Number(totalSiswa) || 1);
  const activeDays = Math.max(1, distinctDays.size);
  const tingkatHadir =
    totalLog === 0
      ? 0
      : Math.min(100, Number(((uniqueUserDays.size / (denomSiswa * activeDays)) * 100).toFixed(1)));

  return {
    total_log: totalLog,
    siswa_hadir: uniqueUsers.size,
    total_siswa: Number(totalSiswa) || 0,
    tingkat_hadir: tingkatHadir,
  };
}

function createApp(poolProvider = ensurePool) {
  const app = express();
  const publicDir = path.join(__dirname, 'public');

  app.use(express.json());
  app.use(cookieParser());
  app.use('/assets', express.static(path.join(publicDir, 'assets'), { dotfiles: 'allow' }));

  // --- Health check ---
  app.get('/api/health', async (_req, res) => {
    try {
      const pool = await poolProvider();
      await pool.query('SELECT 1');
      res.json({ ok: true, database: dbConfig.database });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // --- Daftar Pilihan Kelas Resmi (Publik untuk Register, Login Guru, & Absen Siswa) ---
  app.get('/api/kelas-options', async (_req, res) => {
    try {
      const pool = await poolProvider();
      const [rows] = await pool.query(
        'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas ORDER BY id ASC'
      );
      return res.json({
        success: true,
        sekolah: 'SMAN 1 Dayeuhkolot',
        kelas: rows,
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat daftar kelas: ' + err.message });
    }
  });

  // --- Register (Page 2) ---
  app.post('/api/register', async (req, res) => {
    try {
      const nama = String(req.body.nama || '').trim();
      const password = String(req.body.password || '');
      const email = String(req.body.email || '').trim().toLowerCase();
      const rawKelasId = req.body.kelas_id;

      if (!nama || nama.length < 2) {
        return res.status(400).json({
          success: false,
          message: 'Nama Lengkap wajib diisi (minimal 2 karakter).',
        });
      }

      if (!password || password.length < 4) {
        return res.status(400).json({
          success: false,
          message: 'Password wajib diisi (minimal 4 karakter).',
        });
      }

      const role = resolveRoleFromEmail(email);
      if (!role) {
        return res.status(400).json({
          success: false,
          message:
            'Format email tidak valid! Email wajib berakhiran .siswa@email.com (untuk Siswa) atau .guru@email.com (untuk Guru).',
        });
      }

      const pool = await poolProvider();

      let assignedKelasId = null;
      let assignedKelasNama = null;
      if (role === 'guru') {
        const parsedKelasId = Number(rawKelasId);
        if (!Number.isInteger(parsedKelasId) || parsedKelasId < 1) {
          return res.status(400).json({
            success: false,
            message: 'Guru (Wali Kelas) wajib memilih 1 kelas (10 A, 10 B, 10 C, atau 10 D).',
          });
        }
        const [kelasCheck] = await pool.query(
          'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
          [parsedKelasId]
        );
        if (kelasCheck.length === 0) {
          return res.status(400).json({
            success: false,
            message: 'Kelas wali kelas yang dipilih tidak ditemukan.',
          });
        }
        assignedKelasId = kelasCheck[0].id;
        assignedKelasNama = kelasCheck[0].nama_kelas;
      } else if (rawKelasId !== undefined && rawKelasId !== null && rawKelasId !== '') {
        const parsedKelasId = Number(rawKelasId);
        if (Number.isInteger(parsedKelasId) && parsedKelasId >= 1) {
          const [kelasCheck] = await pool.query(
            'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
            [parsedKelasId]
          );
          if (kelasCheck.length > 0) {
            assignedKelasId = kelasCheck[0].id;
            assignedKelasNama = kelasCheck[0].nama_kelas;
          }
        }
      }

      const [existingRows] = await pool.query(
        'SELECT id, is_verified FROM users WHERE email = ? LIMIT 1',
        [email]
      );

      const passwordHash = await bcrypt.hash(password, 10);
      const otpCode = generateOtp();

      if (existingRows.length > 0) {
        const existing = existingRows[0];
        if (existing.is_verified === 1) {
          return res.status(409).json({
            success: false,
            message: 'Email sudah terdaftar dan aktif. Silakan masuk melalui halaman Login.',
          });
        }

        // Akun belum diverifikasi OTP -> perbarui data, kelas_id & OTP baru
        await pool.query(
          `UPDATE users
           SET nama = ?, password = ?, role = ?, kelas_id = ?, otp_code = ?,
               otp_expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE)
           WHERE id = ?`,
          [nama, passwordHash, role, assignedKelasId, otpCode, OTP_TTL_MINUTES, existing.id]
        );
      } else {
        await pool.query(
          `INSERT INTO users (nama, email, password, role, kelas_id, otp_code, otp_expires_at, is_verified)
           VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), 0)`,
          [nama, email, passwordHash, role, assignedKelasId, otpCode, OTP_TTL_MINUTES]
        );
      }

      return res.status(201).json({
        success: true,
        message: 'Akun berhasil dibuat. Silakan verifikasi kode OTP 6 digit.',
        email,
        role,
        kelas_id: assignedKelasId,
        nama_kelas: assignedKelasNama,
        otp_testing: otpCode,
        expires_in_seconds: OTP_TTL_MINUTES * 60,
      });
    } catch (err) {
      console.error('Register error:', err);
      return res.status(500).json({
        success: false,
        message: 'Terjadi kesalahan server/database saat mendaftar: ' + err.message,
      });
    }
  });

  // --- Verify OTP (Page 15) ---
  app.post('/api/verify-otp', async (req, res) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      const otpCode = String(req.body.otp_code || '').trim();

      if (!email || !/^\d{6}$/.test(otpCode)) {
        return res.status(400).json({
          success: false,
          message: 'Email dan 6 digit kode OTP wajib diisi.',
        });
      }

      const pool = await poolProvider();
      const [rows] = await pool.query(
        `SELECT id, nama, email, role, otp_code, is_verified,
                (otp_expires_at IS NOT NULL AND otp_expires_at >= NOW()) AS not_expired
         FROM users
         WHERE email = ?
         LIMIT 1`,
        [email]
      );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Email tidak ditemukan. Silakan buat akun terlebih dahulu.',
        });
      }

      const user = rows[0];
      if (!user.otp_code || user.otp_code !== otpCode) {
        return res.status(400).json({
          success: false,
          message: 'Kode OTP salah. Periksa kembali 6 digit kode yang Anda masukkan.',
        });
      }

      if (!user.not_expired) {
        return res.status(400).json({
          success: false,
          message: 'Kode OTP sudah kedaluwarsa. Klik "Kirim Ulang Kode" untuk mendapatkan kode baru.',
        });
      }

      await pool.query(
        `UPDATE users
         SET otp_code = NULL, otp_expires_at = NULL, is_verified = 1
         WHERE id = ?`,
        [user.id]
      );

      return res.json({
        success: true,
        message: 'Verifikasi OTP berhasil! Akun Anda kini aktif. Mengalihkan ke Halaman Login...',
        role: user.role,
      });
    } catch (err) {
      console.error('Verify OTP error:', err);
      return res.status(500).json({
        success: false,
        message: 'Terjadi kesalahan saat verifikasi OTP: ' + err.message,
      });
    }
  });

  // --- Resend OTP (Page 15) ---
  app.post('/api/resend-otp', async (req, res) => {
    try {
      const email = String(req.body.email || '').trim().toLowerCase();
      if (!email) {
        return res.status(400).json({
          success: false,
          message: 'Email tidak valid untuk pengiriman ulang OTP.',
        });
      }

      const pool = await poolProvider();
      const [rows] = await pool.query(
        'SELECT id, is_verified FROM users WHERE email = ? LIMIT 1',
        [email]
      );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'Akun dengan email tersebut tidak ditemukan.',
        });
      }

      if (rows[0].is_verified === 1) {
        return res.status(400).json({
          success: false,
          message: 'Akun sudah aktif dan terverifikasi. Silakan langsung Login.',
        });
      }

      const newOtp = generateOtp();
      await pool.query(
        `UPDATE users
         SET otp_code = ?, otp_expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE)
         WHERE id = ?`,
        [newOtp, OTP_TTL_MINUTES, rows[0].id]
      );

      return res.json({
        success: true,
        message: 'Kode OTP baru telah dikirim.',
        email,
        otp_testing: newOtp,
        expires_in_seconds: OTP_TTL_MINUTES * 60,
      });
    } catch (err) {
      console.error('Resend OTP error:', err);
      return res.status(500).json({
        success: false,
        message: 'Gagal membuat kode OTP baru: ' + err.message,
      });
    }
  });

  // --- Login (Page 1, NO OTP) ---
  app.post('/api/login', async (req, res) => {
    try {
      const identifier = String(req.body.identifier || '').trim();
      const password = String(req.body.password || '');
      const role = String(req.body.role || '').trim().toLowerCase();

      if (!['siswa', 'guru'].includes(role)) {
        return res.status(400).json({
          success: false,
          message: 'Pilih role Siswa atau Guru terlebih dahulu.',
        });
      }

      if (!identifier || !password) {
        return res.status(400).json({
          success: false,
          message: 'Email/Username dan Password wajib diisi.',
        });
      }

      const pool = await poolProvider();

      let guruKelas = null;
      if (role === 'guru') {
        const parsedKelasId = Number(req.body.kelas_id);
        if (!Number.isInteger(parsedKelasId) || parsedKelasId < 1) {
          return res.status(400).json({
            success: false,
            message: 'Guru (Wali Kelas) wajib memilih 1 kelas (10 A, 10 B, 10 C, atau 10 D) sebelum masuk.',
          });
        }
        const [kelasCheck] = await pool.query(
          'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
          [parsedKelasId]
        );
        if (kelasCheck.length === 0) {
          return res.status(400).json({
            success: false,
            message: 'Kelas wali kelas yang dipilih tidak ditemukan.',
          });
        }
        guruKelas = kelasCheck[0];
      }

      const [rows] = await pool.query(
        `SELECT id, nama, email, password, role, kelas_id, is_verified
         FROM users
         WHERE (LOWER(email) = LOWER(?) OR LOWER(nama) = LOWER(?))
           AND role = ?`,
        [identifier, identifier, role]
      );

      if (rows.length === 0) {
        return res.status(401).json({
          success: false,
          message: 'Login Gagal. Akun tidak ditemukan untuk role ' + (role === 'siswa' ? 'Siswa' : 'Guru') + '.',
        });
      }

      let matchedUser = null;
      for (const candidate of rows) {
        if (await verifyPassword(password, candidate.password)) {
          matchedUser = candidate;
          break;
        }
      }

      if (!matchedUser) {
        return res.status(401).json({
          success: false,
          message: 'Login Gagal. Email/Username atau Password salah.',
        });
      }

      if (matchedUser.is_verified !== 1) {
        return res.status(403).json({
          success: false,
          code: 'UNVERIFIED',
          email: matchedUser.email,
          message: 'Akun Anda belum aktif. Silakan selesaikan verifikasi OTP terlebih dahulu.',
        });
      }

      if (matchedUser.role === 'guru' && guruKelas) {
        if (matchedUser.kelas_id && Number(matchedUser.kelas_id) !== Number(guruKelas.id)) {
          const [regKelasRows] = await pool.query(
            'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
            [Number(matchedUser.kelas_id)]
          );
          const regKelasNama =
            regKelasRows.length > 0 ? regKelasRows[0].nama_kelas : `Kelas ${matchedUser.kelas_id}`;
          return res.status(403).json({
            success: false,
            code: 'WRONG_CLASS',
            registered_kelas_id: Number(matchedUser.kelas_id),
            registered_nama_kelas: regKelasNama,
            message: `Akses ditolak. Akun ${String(matchedUser.nama || '').trim()} hanya terdaftar sebagai wali kelas ${regKelasNama} di SMAN 1 Dayeuhkolot, bukan wali kelas ${guruKelas.nama_kelas}.`,
          });
        }
        if (!matchedUser.kelas_id) {
          await pool.query('UPDATE users SET kelas_id = ? WHERE id = ?', [
            guruKelas.id,
            matchedUser.id,
          ]);
        }
      }

      const activeKelasId =
        matchedUser.role === 'guru' && guruKelas ? guruKelas.id : matchedUser.kelas_id || null;
      const activeKelasNama =
        matchedUser.role === 'guru' && guruKelas ? guruKelas.nama_kelas : null;

      const token = signToken({
        id: matchedUser.id,
        nama: matchedUser.nama,
        email: matchedUser.email,
        role: matchedUser.role,
        kelas_id: activeKelasId,
        nama_kelas: activeKelasNama,
      });

      const cookieName = COOKIE_BY_ROLE[matchedUser.role];
      res.cookie(cookieName, token, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 12 * 60 * 60 * 1000,
      });

      return res.json({
        success: true,
        message: 'Login Berhasil! Mengalihkan ke Dashboard ' + (matchedUser.role === 'siswa' ? 'Siswa' : 'Guru') + '...',
        redirect: DASHBOARD_BY_ROLE[matchedUser.role],
        user: {
          id: matchedUser.id,
          nama: matchedUser.nama,
          email: matchedUser.email,
          role: matchedUser.role,
          kelas_id: activeKelasId,
          nama_kelas: activeKelasNama,
        },
      });
    } catch (err) {
      console.error('Login error:', err);
      return res.status(500).json({
        success: false,
        message: 'Terjadi kesalahan saat login: ' + err.message,
      });
    }
  });

function buildInsideRadiusPresets(zona) {
  const baseLat = Number(zona.latitude);
  const baseLng = Number(zona.longitude);
  const offsets = [
    { id: 'gerbang-utama', label: 'Gerbang Utama', dLat: -0.000072, dLng: 0.0 },
    { id: 'lapangan-upacara', label: 'Lapangan Upacara', dLat: 0.000105, dLng: 0.00008 },
    { id: 'ruang-kelas', label: 'Ruang Kelas', dLat: -0.00014, dLng: 0.00014 },
    { id: 'perpustakaan', label: 'Perpustakaan', dLat: 0.00018, dLng: -0.00017 },
    { id: 'area-sekolah', label: 'Area Sekolah', dLat: -0.00023, dLng: -0.00021 },
  ];

  return offsets.map((item) => {
    const latitude = Number((baseLat + item.dLat).toFixed(6));
    const longitude = Number((baseLng + item.dLng).toFixed(6));
    const jarak_meter = Math.round(haversineDistanceMeters(latitude, longitude, baseLat, baseLng));
    return {
      id: item.id,
      label: item.label,
      latitude,
      longitude,
      jarak_meter,
    };
  });
}

// --- Zona Lokasi Presensi Resmi ---
  app.get('/api/lokasi-zona', async (_req, res) => {
    try {
      const pool = await poolProvider();
      const [rows] = await pool.query(
        'SELECT id, nama_lokasi, latitude, longitude, radius_meter FROM lokasi_absen ORDER BY id ASC LIMIT 1'
      );
      const zona =
        rows.length > 0
          ? {
              id: rows[0].id,
              nama_lokasi: rows[0].nama_lokasi,
              latitude: Number(rows[0].latitude),
              longitude: Number(rows[0].longitude),
              radius_meter: Number(rows[0].radius_meter) || 50,
            }
          : {
              id: 1,
              ...defaultZonaConfig,
            };

      return res.json({
        success: true,
        zona,
        presets: buildInsideRadiusPresets(zona),
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat zona lokasi: ' + err.message });
    }
  });

  // --- Validasi Geofence & Simpan Absensi (Page 8 & Page 9) ---
  app.post('/api/absensi', async (req, res) => {
    try {
      const role = String(req.body.role || '').trim().toLowerCase();
      if (!COOKIE_BY_ROLE[role]) {
        return res.status(400).json({ success: false, message: 'Role tidak valid.' });
      }

      const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
      if (!session) {
        return res.status(401).json({ success: false, message: 'Sesi login tidak valid. Silakan login ulang.' });
      }

      const latitude = Number(req.body.latitude);
      const longitude = Number(req.body.longitude);
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return res.status(400).json({
          success: false,
          message: 'Koordinat GPS tidak valid. Silakan aktifkan ulang lokasi Anda.',
        });
      }

      const pool = await poolProvider();

      let targetKelas = null;
      if (role === 'siswa') {
        const parsedKelasId = Number(req.body.kelas_id);
        if (!Number.isInteger(parsedKelasId) || parsedKelasId < 1) {
          return res.status(400).json({
            success: false,
            message: 'Silakan pilih kelas Anda (10 A, 10 B, 10 C, atau 10 D) sebelum mengirim absensi.',
          });
        }
        const [kRows] = await pool.query(
          'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
          [parsedKelasId]
        );
        if (kRows.length === 0) {
          return res.status(400).json({
            success: false,
            message: 'Kelas yang dipilih tidak valid.',
          });
        }
        targetKelas = kRows[0];
      } else if (session.kelas_id) {
        const [kRows] = await pool.query(
          'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
          [session.kelas_id]
        );
        if (kRows.length > 0) targetKelas = kRows[0];
      }

      const [zonaRows] = await pool.query(
        'SELECT id, nama_lokasi, latitude, longitude, radius_meter FROM lokasi_absen ORDER BY id ASC LIMIT 1'
      );

      const zona =
        zonaRows.length > 0
          ? {
              nama_lokasi: zonaRows[0].nama_lokasi,
              latitude: Number(zonaRows[0].latitude),
              longitude: Number(zonaRows[0].longitude),
              radius_meter: Number(zonaRows[0].radius_meter) || 50,
            }
          : {
              ...defaultZonaConfig,
            };

      const maxRadius = Math.min(zona.radius_meter, 50);
      const jarakMeter = Math.round(
        haversineDistanceMeters(latitude, longitude, zona.latitude, zona.longitude)
      );

      if (jarakMeter > maxRadius) {
        return res.status(400).json({
          success: false,
          outside_radius: true,
          jarak_meter: jarakMeter,
          radius_meter: maxRadius,
          message: `Posisi Anda berjarak ${jarakMeter} meter dari ${zona.nama_lokasi} (di luar radius resmi ${maxRadius} meter). Absensi tidak dicatat.`,
        });
      }

      const status = 'hadir';
      const keterangan = 'Tepat Waktu';
      const now = new Date();
      const absenKelasId = targetKelas ? targetKelas.id : null;

      await pool.query(
        `INSERT INTO absensi (user_id, kelas_id, latitude, longitude, jarak_meter, status, keterangan, waktu_absen)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
        [session.id, absenKelasId, latitude, longitude, jarakMeter, status, keterangan]
      );

      const waktuFormatted = formatWaktuWib(now);

      return res.status(201).json({
        success: true,
        message: 'Absensi berhasil dicatat.',
        absensi: {
          user_id: session.id,
          nama: session.nama,
          role: session.role,
          kelas_id: absenKelasId,
          nama_kelas: targetKelas ? targetKelas.nama_kelas : null,
          latitude,
          longitude,
          jarak_meter: jarakMeter,
          status,
          keterangan,
          lokasi: zona.nama_lokasi,
          tanggal_label: waktuFormatted.tanggalLabel,
          jam_wib: waktuFormatted.jamWib,
          jam_masuk: waktuFormatted.jamMasuk,
        },
      });
    } catch (err) {
      console.error('Absensi error:', err);
      return res.status(500).json({
        success: false,
        message: 'Terjadi kesalahan saat menyimpan absensi: ' + err.message,
      });
    }
  });

  // --- Session Check per Role (Independent Tabs) ---
  app.get('/api/me/:role', async (req, res) => {
    const role = req.params.role;
    if (!COOKIE_BY_ROLE[role]) {
      return res.status(400).json({ success: false, message: 'Role tidak valid.' });
    }
    const token = req.cookies[COOKIE_BY_ROLE[role]];
    const session = verifyToken(token, role);
    if (!session) {
      return res.status(401).json({ success: false, message: 'Belum login.' });
    }

    let todayStatus = {
      sudahAbsen: false,
      status: 'Belum melakukan absen',
      badge: 'Menunggu',
      jam_masuk: '',
      lokasi: '',
      keterangan: '',
    };

    let resolvedKelasId = session.kelas_id || null;
    let resolvedKelasNama = session.nama_kelas || null;

    try {
      const pool = await poolProvider();
      if (role === 'guru') {
        const targetId = Number(resolvedKelasId) || 1;
        const [kRows] = await pool.query(
          'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
          [targetId]
        );
        if (kRows.length > 0) {
          resolvedKelasId = kRows[0].id;
          resolvedKelasNama = kRows[0].nama_kelas;
        }
      }
      const [absenRows] = await pool.query(
        `SELECT id, jarak_meter, status, keterangan, waktu_absen
         FROM absensi
         WHERE user_id = ?
           AND status = 'hadir'
           AND DATE(waktu_absen) = CURDATE()
         ORDER BY waktu_absen DESC
         LIMIT 1`,
        [session.id]
      );

      if (absenRows.length > 0) {
        const [zonaRows] = await pool.query(
          'SELECT nama_lokasi FROM lokasi_absen ORDER BY id ASC LIMIT 1'
        );
        const row = absenRows[0];
        const formatted = formatWaktuWib(row.waktu_absen);
        todayStatus = {
          sudahAbsen: true,
          status: 'Sudah Melakukan Absensi',
          badge: 'Hadir',
          jam_masuk: formatted.jamMasuk,
          lokasi: zonaRows.length > 0 ? zonaRows[0].nama_lokasi : defaultZonaConfig.nama_lokasi,
          keterangan: row.keterangan || 'Tepat Waktu',
          jarak_meter: row.jarak_meter,
        };
      }
    } catch (err) {
      console.error('Status hari ini error:', err.message);
    }

    return res.json({
      success: true,
      user: {
        id: session.id,
        nama: session.nama,
        email: session.email,
        role: session.role,
        kelas_id: resolvedKelasId,
        nama_kelas: resolvedKelasNama,
      },
      todayStatus,
    });
  });

  // --- Update Profil Akun Saya ---
  app.put('/api/profile/:role', async (req, res) => {
    const role = req.params.role;
    if (!COOKIE_BY_ROLE[role]) {
      return res.status(400).json({ success: false, message: 'Role tidak valid.' });
    }
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.status(401).json({ success: false, message: 'Sesi tidak valid.' });
    }

    const nama = String(req.body.nama || '').trim();
    const password = String(req.body.password || '');

    if (!nama || nama.length < 2) {
      return res.status(400).json({ success: false, message: 'Nama lengkap minimal 2 karakter.' });
    }

    if (password && password.length < 4) {
      return res.status(400).json({ success: false, message: 'Password baru minimal 4 karakter.' });
    }

    try {
      const pool = await poolProvider();
      if (password) {
        const hash = await bcrypt.hash(password, 10);
        await pool.query('UPDATE users SET nama = ?, password = ? WHERE id = ?', [nama, hash, session.id]);
      } else {
        await pool.query('UPDATE users SET nama = ? WHERE id = ?', [nama, session.id]);
      }

      const newToken = signToken({
        id: session.id,
        nama,
        email: session.email,
        role: session.role,
        kelas_id: session.kelas_id || null,
        nama_kelas: session.nama_kelas || null,
      });
      res.cookie(COOKIE_BY_ROLE[role], newToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 12 * 60 * 60 * 1000,
      });

      return res.json({
        success: true,
        message: 'Profil berhasil diperbarui.',
        user: {
          id: session.id,
          nama,
          email: session.email,
          role: session.role,
          kelas_id: session.kelas_id || null,
          nama_kelas: session.nama_kelas || null,
        },
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memperbarui profil: ' + err.message });
    }
  });

  // --- Riwayat Absensi ---
  app.get('/api/riwayat-absensi/:role', async (req, res) => {
    const role = req.params.role;
    if (!COOKIE_BY_ROLE[role]) {
      return res.status(400).json({ success: false, message: 'Role tidak valid.' });
    }
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.status(401).json({ success: false, message: 'Belum login.' });
    }

    try {
      const pool = await poolProvider();
      const [zonaRows] = await pool.query('SELECT nama_lokasi FROM lokasi_absen ORDER BY id ASC LIMIT 1');
      const namaLokasi = zonaRows.length > 0 ? zonaRows[0].nama_lokasi : defaultZonaConfig.nama_lokasi;

      const [rows] = await pool.query(
        `SELECT id, jarak_meter, status, keterangan, waktu_absen
         FROM absensi
         WHERE user_id = ?
         ORDER BY waktu_absen DESC
         LIMIT 50`,
        [session.id]
      );

      const items = rows.map((row) => {
        const f = formatWaktuWib(row.waktu_absen);
        return {
          id: row.id,
          tanggal: f.tanggalLabel,
          iso_date: f.isoDate,
          tanggal_slash_full: f.slashFull,
          tanggal_slash_short: f.slashShort,
          year: f.year,
          month: f.month,
          day: f.day,
          jam_hms: f.hms,
          jam_wib: f.jamWib,
          jam_masuk: f.jamMasuk,
          lokasi: namaLokasi,
          jarak_meter: row.jarak_meter,
          status: row.status,
          keterangan: row.keterangan || 'Tepat Waktu',
        };
      });

      return res.json({
        success: true,
        user: {
          id: session.id,
          nama: session.nama,
          email: session.email,
          role: session.role,
        },
        items,
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat riwayat: ' + err.message });
    }
  });

  // --- Rincian 1 Catatan Absensi (Page 14) ---
  app.get('/api/riwayat-absensi/:role/:id', async (req, res) => {
    const role = req.params.role;
    if (!COOKIE_BY_ROLE[role]) {
      return res.status(400).json({ success: false, message: 'Role tidak valid.' });
    }
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.status(401).json({ success: false, message: 'Belum login.' });
    }

    const absenId = Number(req.params.id);
    if (!Number.isInteger(absenId) || absenId < 1) {
      return res.status(400).json({ success: false, message: 'ID absensi tidak valid.' });
    }

    try {
      const pool = await poolProvider();
      const [zonaRows] = await pool.query('SELECT nama_lokasi FROM lokasi_absen ORDER BY id ASC LIMIT 1');
      const namaLokasi = zonaRows.length > 0 ? zonaRows[0].nama_lokasi : defaultZonaConfig.nama_lokasi;

      const [rows] = await pool.query(
        `SELECT id, jarak_meter, status, keterangan, waktu_absen
         FROM absensi
         WHERE id = ? AND user_id = ?
         LIMIT 1`,
        [absenId, session.id]
      );

      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: 'Catatan absensi tidak ditemukan.' });
      }

      const row = rows[0];
      const f = formatWaktuWib(row.waktu_absen);
      return res.json({
        success: true,
        user: {
          id: session.id,
          nama: session.nama,
          email: session.email,
          role: session.role,
        },
        detail: {
          id: row.id,
          tanggal: f.tanggalLabel,
          iso_date: f.isoDate,
          tanggal_slash_full: f.slashFull,
          tanggal_slash_short: f.slashShort,
          jam_hms: f.hms,
          jam_wib: f.jamWib,
          jam_masuk: f.jamMasuk,
          lokasi: namaLokasi,
          jarak_meter: row.jarak_meter,
          status: row.status,
          keterangan: row.keterangan || 'Tepat Waktu',
        },
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat rincian absensi: ' + err.message });
    }
  });

  // --- Kelas Binaan Wali Kelas & Kehadiran Real-Time (Khusus Guru — 1 Kelas) ---
  app.get('/api/kelas', async (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.status(401).json({ success: false, message: 'Akses khusus Guru. Silakan login sebagai Guru.' });
    }

    try {
      const pool = await poolProvider();
      const waliKelasId = Number(session.kelas_id) || 1;
      const [kelasRows] = await pool.query(
        'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
        [waliKelasId]
      );
      const [todayRows] = await pool.query(
        `SELECT COALESCE(a.kelas_id, u.kelas_id, 1) AS kelas_id, COUNT(DISTINCT a.user_id) AS hadir_count
         FROM absensi a
         INNER JOIN users u ON u.id = a.user_id
         WHERE u.role = 'siswa'
           AND a.status = 'hadir'
           AND DATE(a.waktu_absen) = CURDATE()
         GROUP BY COALESCE(a.kelas_id, u.kelas_id, 1)`
      );

      const hadirMap = new Map(todayRows.map((r) => [Number(r.kelas_id), Number(r.hadir_count)]));

      const kelas = kelasRows.map((k) => {
        const hadirCount = hadirMap.get(Number(k.id)) || 0;
        const jumlahSiswa = Number(k.jumlah_siswa) || 1;
        const persentase = Math.min(100, Math.round((hadirCount / jumlahSiswa) * 100));
        return {
          id: k.id,
          nama_kelas: k.nama_kelas,
          jumlah_siswa: jumlahSiswa,
          hadir_count: hadirCount,
          persentase,
          ikon: k.ikon || 'cap',
        };
      });

      return res.json({ success: true, kelas });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat daftar kelas: ' + err.message });
    }
  });

  // --- Tambah Kelas Baru (Khusus Guru) ---
  app.post('/api/kelas', async (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.status(401).json({ success: false, message: 'Akses khusus Guru.' });
    }

    const namaKelas = String(req.body.nama_kelas || '').trim();
    const jumlahSiswa = Number(req.body.jumlah_siswa || 32);
    const ikon = ['cap', 'sigma', 'calc'].includes(req.body.ikon) ? req.body.ikon : 'cap';

    if (!namaKelas || namaKelas.length < 2) {
      return res.status(400).json({ success: false, message: 'Nama kelas wajib diisi (minimal 2 karakter).' });
    }

    if (!Number.isInteger(jumlahSiswa) || jumlahSiswa < 1 || jumlahSiswa > 100) {
      return res.status(400).json({ success: false, message: 'Jumlah siswa harus antara 1 sampai 100.' });
    }

    try {
      const pool = await poolProvider();
      const [dup] = await pool.query('SELECT id FROM kelas WHERE LOWER(nama_kelas) = LOWER(?) LIMIT 1', [namaKelas]);
      if (dup.length > 0) {
        return res.status(409).json({ success: false, message: 'Nama kelas sudah ada.' });
      }

      const [result] = await pool.query(
        'INSERT INTO kelas (nama_kelas, jumlah_siswa, ikon) VALUES (?, ?, ?)',
        [namaKelas, jumlahSiswa, ikon]
      );

      return res.status(201).json({
        success: true,
        message: 'Kelas baru berhasil ditambahkan.',
        kelas: {
          id: result.insertId,
          nama_kelas: namaKelas,
          jumlah_siswa: jumlahSiswa,
          hadir_count: 0,
          persentase: 0,
          ikon,
        },
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal menambah kelas: ' + err.message });
    }
  });

  // --- Rekap Seluruh Absensi per Kelas Real-Time (Khusus Guru) ---
  app.get('/api/kelas/:id/absensi', async (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.status(401).json({ success: false, message: 'Akses khusus Guru.' });
    }

    const kelasId = Number(req.params.id);
    if (!Number.isInteger(kelasId) || kelasId < 1) {
      return res.status(400).json({ success: false, message: 'ID kelas tidak valid.' });
    }

    if (session.kelas_id && Number(session.kelas_id) !== kelasId) {
      return res.status(403).json({
        success: false,
        message: `Akses ditolak. Anda login sebagai Wali Kelas ${session.nama_kelas || session.kelas_id}.`,
      });
    }

    try {
      const pool = await poolProvider();
      const [kelasRows] = await pool.query(
        'SELECT id, nama_kelas, jumlah_siswa, ikon FROM kelas WHERE id = ? LIMIT 1',
        [kelasId]
      );
      if (kelasRows.length === 0) {
        return res.status(404).json({ success: false, message: 'Kelas tidak ditemukan.' });
      }
      const kelas = kelasRows[0];

      const [zonaRows] = await pool.query('SELECT nama_lokasi FROM lokasi_absen ORDER BY id ASC LIMIT 1');
      const namaLokasi = zonaRows.length > 0 ? zonaRows[0].nama_lokasi : defaultZonaConfig.nama_lokasi;

      const [rows] = await pool.query(
        `SELECT a.id, a.user_id, u.nama, u.email, a.jarak_meter, a.status, a.keterangan, a.waktu_absen
         FROM absensi a
         INNER JOIN users u ON u.id = a.user_id
         WHERE u.role = 'siswa'
           AND COALESCE(a.kelas_id, u.kelas_id, 1) = ?
           AND a.status = 'hadir'
         ORDER BY a.waktu_absen DESC`,
        [kelasId]
      );

      const nowWib = formatWaktuWib(new Date());
      const uniqueTodayStudents = new Set();
      let terlambatTodayCount = 0;

      const items = rows.map((row) => {
        const f = formatWaktuWib(row.waktu_absen);
        const isToday = f.shortDate === nowWib.shortDate;
        const ket = row.keterangan || 'Tepat Waktu';
        if (isToday) {
          uniqueTodayStudents.add(row.user_id);
          if (ket.toLowerCase().includes('terlambat')) {
            terlambatTodayCount += 1;
          }
        }
        return {
          id: row.id,
          user_id: row.user_id,
          nama: row.nama,
          email: row.email,
          tanggal_singkat: f.shortDate,
          tanggal_lengkap: f.tanggalLabel,
          jam_masuk: f.jamMasuk,
          jam_wib: f.jamWib,
          lokasi: namaLokasi,
          jarak_meter: row.jarak_meter,
          status: row.status,
          keterangan: ket,
        };
      });

      const jumlahSiswa = Number(kelas.jumlah_siswa) || 1;
      const siswaHadir = uniqueTodayStudents.size;
      const totalKehadiranPersen = Math.min(100, Math.round((siswaHadir / jumlahSiswa) * 100));
      const rataRataTerlambatPersen =
        siswaHadir > 0 ? Math.round((terlambatTodayCount / siswaHadir) * 100) : 0;

      return res.json({
        success: true,
        kelas: {
          id: kelas.id,
          nama_kelas: kelas.nama_kelas,
          jumlah_siswa: jumlahSiswa,
        },
        summary: {
          total_kehadiran_persen: totalKehadiranPersen,
          siswa_hadir: siswaHadir,
          total_siswa: jumlahSiswa,
          rata_rata_terlambat_persen: rataRataTerlambatPersen,
        },
        items,
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat rekap absensi: ' + err.message });
    }
  });

  // --- Laporan Kehadiran Siswa (Khusus Guru) ---
  app.get('/api/guru/laporan-kehadiran', async (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.status(401).json({ success: false, message: 'Akses khusus Guru. Silakan login sebagai Guru.' });
    }

    const rawRange = String(req.query.range || 'bulan').toLowerCase();
    const rangeKey = ['hari', 'minggu', 'bulan'].includes(rawRange) ? rawRange : 'bulan';
    const period = getWibCalendarRange(rangeKey);

    try {
      const pool = await poolProvider();
      const { zona, kelasList, records } = await fetchSiswaAttendanceDataset(pool);
      const waliKelasId = Number(session.kelas_id) || 1;
      const waliKelas =
        kelasList.find((k) => k.id === waliKelasId) ||
        kelasList[0] || { id: 1, nama_kelas: '10 A', jumlah_siswa: 32 };

      const filtered = records.filter(
        (r) =>
          r.kelas_id === waliKelas.id &&
          r.iso_date >= period.startIso &&
          r.iso_date <= period.endIso
      );
      const summary = summarizeAttendanceRecords(filtered, waliKelas.jumlah_siswa);

      const riwayatDokumen = [
        {
          id: 'laporan-mei-9',
          filename: 'Laporan_Mei_9.pdf',
          badge: 'Terbaru',
          format: 'pdf',
          range_text: '9/05/26 - 9/05/26',
          size_text: '2.4 MB',
          note: 'Disahkan Wali Kelas',
          dari: period.startIso,
          sampai: period.endIso,
        },
        {
          id: 'rekap-kehadiran-w4',
          filename: 'Rekap_Kehadiran_W4.xlsx',
          badge: 'Spreadsheet',
          format: 'xlsx',
          range_text: '02/05/26 - 04/05/26',
          size_text: '842 KB',
          note: 'Data Mentah GPS',
          dari: period.startIso,
          sampai: period.endIso,
        },
        {
          id: 'laporan-mei-2',
          filename: 'Laporan_Mei_2.pdf',
          badge: null,
          format: 'pdf',
          range_text: '02/05/26 - 02/05/26',
          size_text: '1.1 MB',
          note: 'Arsip Mingguan',
          dari: period.startIso,
          sampai: period.endIso,
        },
      ];

      return res.json({
        success: true,
        range: period.range,
        periode_label: period.periodeLabel,
        start_date: period.startIso,
        end_date: period.endIso,
        sekolah: zona.nama_lokasi,
        radius_meter: zona.radius_meter,
        kelas_id: waliKelas.id,
        nama_kelas: waliKelas.nama_kelas,
        summary,
        riwayat_dokumen: riwayatDokumen,
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat laporan kehadiran: ' + err.message });
    }
  });

  // --- Metadata Cetak Laporan (Khusus Guru) ---
  app.get('/api/guru/cetak-laporan/meta', async (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.status(401).json({ success: false, message: 'Akses khusus Guru.' });
    }

    try {
      const pool = await poolProvider();
      const { zona, kelasList } = await fetchSiswaAttendanceDataset(pool);
      const totalSiswaSekolah = kelasList.reduce((acc, k) => acc + k.jumlah_siswa, 0);

      const jenjangMap = new Map();
      for (const k of kelasList) {
        const key = k.jenjang;
        if (!jenjangMap.has(key)) {
          jenjangMap.set(key, {
            jenjang: key,
            label: key === 'Lainnya' ? 'Kelas Lainnya' : `Jenjang Kelas ${key}`,
            total_siswa: 0,
            jumlah_kelas: 0,
          });
        }
        const entry = jenjangMap.get(key);
        entry.total_siswa += k.jumlah_siswa;
        entry.jumlah_kelas += 1;
      }

      const monthRange = getWibCalendarRange('bulan');
      const todayIso = formatWaktuWib(new Date()).isoDate;
      const waliKelasId = Number(session.kelas_id) || 1;
      const waliKelas =
        kelasList.find((k) => k.id === waliKelasId) ||
        kelasList[0] || { id: 1, nama_kelas: '10 A' };

      return res.json({
        success: true,
        guru: {
          id: session.id,
          nama: session.nama,
          email: session.email,
          kelas_id: waliKelas.id,
          nama_kelas: waliKelas.nama_kelas,
        },
        default_kelas_id: waliKelas.id,
        sekolah: {
          nama_lokasi: zona.nama_lokasi,
          radius_meter: zona.radius_meter,
          total_siswa: totalSiswaSekolah,
          jumlah_kelas: kelasList.length,
        },
        kelas: kelasList,
        jenjang_list: Array.from(jenjangMap.values()),
        default_dates: {
          dari: monthRange.startIso,
          sampai: todayIso,
        },
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal memuat metadata cetak laporan: ' + err.message });
    }
  });

  // --- Unduh File Laporan Rekap Absensi (PDF / XLSX / CSV) ---
  app.get('/api/guru/cetak-laporan/download', async (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.status(401).json({ success: false, message: 'Akses khusus Guru.' });
    }

    const rawFormat = String(req.query.format || 'pdf').toLowerCase();
    const format = ['pdf', 'xlsx', 'csv'].includes(rawFormat) ? rawFormat : 'pdf';
    const rawFilter = String(req.query.filter || 'kelas').toLowerCase();
    const filterType = ['sekolah', 'jenjang', 'kelas'].includes(rawFilter) ? rawFilter : 'kelas';
    const dariIso = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.dari || '')) ? String(req.query.dari) : '';
    const sampaiIso = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.sampai || '')) ? String(req.query.sampai) : '';

    try {
      const pool = await poolProvider();
      const { zona, kelasList, records } = await fetchSiswaAttendanceDataset(pool);

      let targetTotalSiswa = kelasList.reduce((acc, k) => acc + k.jumlah_siswa, 0);
      let filterLabel = `Seluruh Sekolah (${zona.nama_lokasi})`;
      let scopeSlug = 'Seluruh_Sekolah';

      let filtered = records.filter((r) => {
        if (dariIso && r.iso_date < dariIso) return false;
        if (sampaiIso && r.iso_date > sampaiIso) return false;
        return true;
      });

      if (filterType === 'kelas') {
        const reqKelasId = Number(req.query.kelas_id) || Number(session.kelas_id) || 1;
        if (session.kelas_id && reqKelasId !== Number(session.kelas_id)) {
          return res.status(403).json({
            success: false,
            message: `Akses ditolak. Anda hanya terdaftar sebagai wali kelas ${session.nama_kelas || session.kelas_id} di SMAN 1 Dayeuhkolot.`,
          });
        }
        const chosenKelas =
          kelasList.find((k) => k.id === reqKelasId) ||
          kelasList[0] || { id: 1, nama_kelas: '10 A', jumlah_siswa: 32, jenjang: '10' };
        filtered = filtered.filter((r) => r.kelas_id === chosenKelas.id);
        targetTotalSiswa = chosenKelas.jumlah_siswa;
        filterLabel = `Per Kelas (${chosenKelas.nama_kelas} - ${zona.nama_lokasi})`;
        scopeSlug = chosenKelas.nama_kelas.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      } else if (filterType === 'jenjang') {
        const reqJenjang = String(req.query.jenjang || (kelasList[0] && kelasList[0].jenjang) || '10');
        const matchingKelas = kelasList.filter((k) => k.jenjang === reqJenjang);
        const matchingIds = new Set(matchingKelas.map((k) => k.id));
        filtered = filtered.filter((r) => matchingIds.has(r.kelas_id));
        targetTotalSiswa = matchingKelas.reduce((acc, k) => acc + k.jumlah_siswa, 0) || targetTotalSiswa;
        filterLabel = `Per Jenjang (Kelas ${reqJenjang} - ${zona.nama_lokasi})`;
        scopeSlug = `Jenjang_${reqJenjang}`;
      }

      const summary = summarizeAttendanceRecords(filtered, targetTotalSiswa);
      const nowWib = formatWaktuWib(new Date());
      const printedAtWib = `${nowWib.tanggalLabel}, ${nowWib.jamWib}`;
      const periodeLabel = formatPeriodeCustom(dariIso, sampaiIso);
      const sha256Hash = buildSha256Metadata({
        school: zona.nama_lokasi,
        filterLabel,
        periodeLabel,
        guruId: session.id,
        rowCount: filtered.length,
        generatedAt: nowWib.isoDate + 'T' + nowWib.hms,
      });

      const datePart = dariIso && sampaiIso ? `${dariIso}_${sampaiIso}` : nowWib.isoDate;
      const filename = `Laporan_Kehadiran_${scopeSlug}_${datePart}.${format}`;

      if (req.query.preview === 'json') {
        return res.json({
          success: true,
          filename,
          format,
          schoolName: zona.nama_lokasi,
          periodeLabel,
          filterLabel,
          printedAtWib,
          sha256Hash,
          summary,
          rows: filtered,
        });
      }

      let fileBuffer;
      let contentType;
      const payload = {
        schoolName: zona.nama_lokasi,
        periodeLabel,
        filterLabel,
        guruNama: session.nama,
        guruEmail: session.email,
        printedAtWib,
        summary,
        rows: filtered,
        sha256Hash,
      };

      if (format === 'xlsx') {
        fileBuffer = buildAttendanceXlsx(payload);
        contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      } else if (format === 'csv') {
        fileBuffer = buildAttendanceCsv(payload);
        contentType = 'text/csv; charset=utf-8';
      } else {
        fileBuffer = buildAttendancePdf(payload);
        contentType = 'application/pdf';
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Report-Filename', filename);
      res.setHeader('X-Report-Sha256', sha256Hash);
      res.setHeader('X-Report-Row-Count', String(filtered.length));
      return res.send(fileBuffer);
    } catch (err) {
      return res.status(500).json({ success: false, message: 'Gagal membuat file laporan: ' + err.message });
    }
  });

  // --- Logout per Role (Independent Tabs) ---
  app.post('/api/logout/:role', (req, res) => {
    const role = req.params.role;
    if (!COOKIE_BY_ROLE[role]) {
      return res.status(400).json({ success: false, message: 'Role tidak valid.' });
    }
    res.clearCookie(COOKIE_BY_ROLE[role], { path: '/' });
    return res.json({ success: true, message: 'Logout berhasil.' });
  });

  // --- HTML Page Routes ---
  app.get(['/', '/login'], (_req, res) => {
    res.sendFile('login.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/register', (_req, res) => {
    res.sendFile('register.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/register-failed', (_req, res) => {
    res.sendFile('register-failed.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/register-success', (_req, res) => {
    res.sendFile('register-success.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/verify-otp', (_req, res) => {
    res.sendFile('verify-otp.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/login-success', (_req, res) => {
    res.sendFile('login-success.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/login-failed', (_req, res) => {
    res.sendFile('login-failed.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/aktifkan-lokasi', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('aktifkan-lokasi.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/lokasi-anda', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('lokasi-anda.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/memeriksa-lokasi', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('memeriksa-lokasi.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/berhasil-absen', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('berhasil-absen.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/gagal-absen', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('gagal-absen.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/akun-saya', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('akun-saya.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/riwayat-absensi', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('riwayat-absensi.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/rekap-kehadiran', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('rekap-kehadiran.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/rincian-kehadiran', (req, res) => {
    const role = req.query.role === 'guru' ? 'guru' : 'siswa';
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE[role]], role);
    if (!session) {
      return res.redirect(`/login?role=${role}`);
    }
    return res.sendFile('rincian-kehadiran.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/dashboard-siswa', (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.siswa], 'siswa');
    if (!session) {
      return res.redirect('/login?role=siswa');
    }
    return res.sendFile('dashboard-siswa.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/dashboard-guru', (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.redirect('/login?role=guru');
    }
    return res.sendFile('dashboard-guru.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/daftar-kelas', (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.redirect('/login?role=guru');
    }
    return res.sendFile('daftar-kelas.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/rekap-absensi', (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.redirect('/login?role=guru');
    }
    return res.sendFile('rekap-absensi.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/laporan-kehadiran', (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.redirect('/login?role=guru');
    }
    return res.sendFile('laporan-kehadiran.html', { root: publicDir, dotfiles: 'allow' });
  });

  app.get('/cetak-laporan', (req, res) => {
    const session = verifyToken(req.cookies[COOKIE_BY_ROLE.guru], 'guru');
    if (!session) {
      return res.redirect('/login?role=guru');
    }
    return res.sendFile('cetak-laporan.html', { root: publicDir, dotfiles: 'allow' });
  });

  return app;
}

if (require.main === module) {
  (async () => {
    try {
      await initDb();
      console.log(`[DB] Tersambung ke MySQL ${dbConfig.host}:${dbConfig.port}/${dbConfig.database} (tabel users siap)`);
    } catch (err) {
      console.error(`[DB] Gagal memulai server karena koneksi MySQL bermasalah:\n    ${err.message}`);
      process.exit(1);
    }

    const app = createApp();
    app.listen(PORT, () => {
      console.log(`[Server] Sistem Absensi Berbasis GPS berjalan di http://localhost:${PORT}`);
    });
  })();
}

module.exports = {
  createApp,
  resolveRoleFromEmail,
  generateOtp,
  signToken,
  verifyToken,
  haversineDistanceMeters,
};
