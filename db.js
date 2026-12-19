const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

// Muat file .env secara ringan jika ada (tanpa mengubah env yang sudah diset)
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

const dbConfig = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3307),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : '',
  database: process.env.DB_NAME || 'web_tracely',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
};

const defaultZonaConfig = {
  nama_lokasi: process.env.ZONA_NAMA || 'SMAN 1 Dayeuhkolot',
  latitude: Number(process.env.ZONA_LAT || -6.9765),
  longitude: Number(process.env.ZONA_LNG || 107.6305),
  radius_meter: Number(process.env.ZONA_RADIUS || 50),
};

let pool = null;
let initPromise = null;

function formatDbError(err) {
  if (err && (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === 'ETIMEDOUT')) {
    return new Error(
      `Layanan MySQL belum aktif atau tidak dapat dihubungi di ${dbConfig.host}:${dbConfig.port}. Pastikan XAMPP/MySQL Server sudah dijalankan.`
    );
  }
  if (err && err.code === 'ER_ACCESS_DENIED_ERROR') {
    return new Error(
      `Koneksi MySQL ditolak untuk user '${dbConfig.user}'@${dbConfig.host}:${dbConfig.port}. ` +
        `MySQL Anda membutuhkan password (atau port berbeda). ` +
        `Jika memakai password root, isi DB_PASSWORD di file .env; jika memakai XAMPP dengan password kosong, pastikan service MySQL lain tidak memakai port ${dbConfig.port}.`
    );
  }
  return err;
}

/**
 * Menghubungkan ke MySQL, memastikan database `web_tracely` dan tabel `users` tersedia,
 * lalu membuat pool mysql2/promise yang siap dipakai oleh seluruh route.
 */
async function initDb() {
  if (pool) {
    return pool;
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const { database, ...serverConfig } = dbConfig;
    let bootstrapConn;

    try {
      bootstrapConn = await mysql.createConnection(serverConfig);
      await bootstrapConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } catch (err) {
      throw formatDbError(err);
    } finally {
      if (bootstrapConn) {
        await bootstrapConn.end().catch(() => {});
      }
    }

    const createdPool = mysql.createPool(dbConfig);

    try {
      // Uji koneksi pool dan pastikan tabel users tersedia
      await createdPool.query('SELECT 1');
      await createdPool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id INT AUTO_INCREMENT PRIMARY KEY,
          nama VARCHAR(100) NOT NULL,
          email VARCHAR(100) NOT NULL UNIQUE,
          password VARCHAR(255) NOT NULL,
          role ENUM('siswa', 'guru') NOT NULL,
          otp_code VARCHAR(6) NULL,
          otp_expires_at DATETIME NULL,
          is_verified TINYINT(1) NOT NULL DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      // Tambahkan/perbaiki kolom jika tabel users sudah dibuat sebelumnya
      const [cols] = await createdPool.query(
        `SELECT COLUMN_NAME, CHARACTER_MAXIMUM_LENGTH
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users'`,
        [database]
      );
      const colMap = new Map(cols.map((c) => [c.COLUMN_NAME, c]));

      if (!colMap.has('password')) {
        await createdPool.query(`ALTER TABLE users ADD COLUMN password VARCHAR(255) NOT NULL DEFAULT '' AFTER email`);
      } else if ((colMap.get('password').CHARACTER_MAXIMUM_LENGTH || 0) < 255) {
        await createdPool.query(`ALTER TABLE users MODIFY COLUMN password VARCHAR(255) NOT NULL`);
      }

      if (!colMap.has('is_verified')) {
        await createdPool.query(`ALTER TABLE users ADD COLUMN is_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER otp_expires_at`);
      }
      if (!colMap.has('kelas_id')) {
        await createdPool.query(`ALTER TABLE users ADD COLUMN kelas_id INT NULL DEFAULT 1 AFTER role`);
      }
      if (!colMap.has('created_at')) {
        await createdPool.query(`ALTER TABLE users ADD COLUMN created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`);
      }

      // Pastikan tabel kelas tersedia dan memiliki 4 kelas resmi: 10 A, 10 B, 10 C, 10 D
      await createdPool.query(`
        CREATE TABLE IF NOT EXISTS kelas (
          id INT AUTO_INCREMENT PRIMARY KEY,
          nama_kelas VARCHAR(100) NOT NULL UNIQUE,
          jumlah_siswa INT NOT NULL DEFAULT 32,
          ikon VARCHAR(30) NOT NULL DEFAULT 'cap',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);

      const legacyRenameMap = [
        ['Kelas 10 - A', '10 A'],
        ['Kelas 10 - B', '10 B'],
        ['11 MIPA 1', '10 C'],
      ];
      for (const [oldName, newName] of legacyRenameMap) {
        const [existsNew] = await createdPool.query(
          'SELECT id FROM kelas WHERE nama_kelas = ? LIMIT 1',
          [newName]
        );
        if (existsNew.length === 0) {
          await createdPool.query('UPDATE kelas SET nama_kelas = ? WHERE nama_kelas = ?', [
            newName,
            oldName,
          ]);
        }
      }

      const defaultClasses = [
        [1, '10 A', 32, 'cap'],
        [2, '10 B', 34, 'sigma'],
        [3, '10 C', 32, 'calc'],
        [4, '10 D', 32, 'cap'],
      ];
      for (const [id, namaKelas, jumlahSiswa, ikon] of defaultClasses) {
        await createdPool.query(
          `INSERT IGNORE INTO kelas (id, nama_kelas, jumlah_siswa, ikon) VALUES (?, ?, ?, ?)`,
          [id, namaKelas, jumlahSiswa, ikon]
        );
      }

      // Pastikan akun lama yang belum memiliki kelas_id diarahkan ke kelas 1 (10 A)
      await createdPool.query(
        `UPDATE users SET kelas_id = 1 WHERE kelas_id IS NULL`
      );

      // Seed & ikat akun guru wali kelas resmi: Helfi -> 10 A (id=1), Jaka -> 10 B (id=2)
      await createdPool.query(
        `INSERT IGNORE INTO users (nama, email, password, role, kelas_id, otp_code, otp_expires_at, is_verified)
         VALUES
           ('Helfi Anore', 'Helfi.guru@email.com', 'password123', 'guru', 1, NULL, NULL, 1),
           ('Jaka Ahmad', 'jaka.guru@email.com', 'password123', 'guru', 2, NULL, NULL, 1)`
      );
      await createdPool.query(
        `UPDATE users SET kelas_id = 1, is_verified = 1, nama = TRIM(BOTH '\r' FROM TRIM(BOTH '\n' FROM nama))
         WHERE role = 'guru' AND LOWER(email) = 'helfi.guru@email.com'`
      );
      await createdPool.query(
        `UPDATE users SET kelas_id = 2, is_verified = 1
         WHERE role = 'guru' AND LOWER(email) = 'jaka.guru@email.com'`
      );

      // Aktifkan akun lama yang belum punya OTP tertunda (mis. Alvi.siswa@email.com & Helfi.guru@email.com)
      await createdPool.query(
        `UPDATE users
         SET is_verified = 1
         WHERE is_verified = 0
           AND otp_code IS NULL
           AND LOWER(email) IN ('alvi.siswa@email.com', 'helfi.guru@email.com')`
      );

      // Seed 5 akun siswa dummy terverifikasi untuk demo presentasi (password: password123)
      const dummySiswaAccounts = [
        ['Raka Pratama', 'raka.siswa@email.com'],
        ['Nadia Kusuma', 'nadia.siswa@email.com'],
        ['Fajar Nugroho', 'fajar.siswa@email.com'],
        ['Sinta Dewi', 'sinta.siswa@email.com'],
        ['Dimas Saputra', 'dimas.siswa@email.com'],
      ];
      for (const [nama, email] of dummySiswaAccounts) {
        await createdPool.query(
          `INSERT IGNORE INTO users (nama, email, password, role, otp_code, otp_expires_at, is_verified)
           VALUES (?, ?, 'password123', 'siswa', NULL, NULL, 1)`,
          [nama, email]
        );
      }

      // Pastikan tabel lokasi_absen tersedia dan diset ke SMAN 1 Dayeuhkolot (radius 50m)
      await createdPool.query(`
        CREATE TABLE IF NOT EXISTS lokasi_absen (
          id INT AUTO_INCREMENT PRIMARY KEY,
          nama_lokasi VARCHAR(100) NOT NULL,
          latitude DECIMAL(10, 8) NOT NULL,
          longitude DECIMAL(11, 8) NOT NULL,
          radius_meter INT NOT NULL DEFAULT 50
        )
      `);

      const [zonaRows] = await createdPool.query(
        'SELECT id, nama_lokasi, latitude, longitude, radius_meter FROM lokasi_absen ORDER BY id ASC LIMIT 1'
      );
      if (zonaRows.length === 0) {
        await createdPool.query(
          `INSERT INTO lokasi_absen (nama_lokasi, latitude, longitude, radius_meter)
           VALUES (?, ?, ?, ?)`,
          [
            defaultZonaConfig.nama_lokasi,
            defaultZonaConfig.latitude,
            defaultZonaConfig.longitude,
            defaultZonaConfig.radius_meter,
          ]
        );
      } else if (
        zonaRows[0].nama_lokasi === 'Area Sekolah Utama' ||
        zonaRows[0].nama_lokasi === 'SMAN 1 Bandung' ||
        Number(zonaRows[0].radius_meter) !== defaultZonaConfig.radius_meter
      ) {
        await createdPool.query(
          `UPDATE lokasi_absen
           SET nama_lokasi = ?, latitude = ?, longitude = ?, radius_meter = ?
           WHERE id = ?`,
          [
            defaultZonaConfig.nama_lokasi,
            defaultZonaConfig.latitude,
            defaultZonaConfig.longitude,
            defaultZonaConfig.radius_meter,
            zonaRows[0].id,
          ]
        );
      }

      // Pastikan tabel absensi tersedia beserta kolom kelas_id dan keterangan
      await createdPool.query(`
        CREATE TABLE IF NOT EXISTS absensi (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT NOT NULL,
          kelas_id INT NULL,
          latitude DECIMAL(10, 8) NOT NULL,
          longitude DECIMAL(11, 8) NOT NULL,
          jarak_meter INT NOT NULL,
          status ENUM('hadir', 'di_luar_radius') NOT NULL,
          keterangan VARCHAR(100) NULL,
          waktu_absen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_absensi_user_waktu (user_id, waktu_absen),
          INDEX idx_absensi_kelas_waktu (kelas_id, waktu_absen)
        )
      `);

      const [absenCols] = await createdPool.query(
        `SELECT COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'absensi'`,
        [database]
      );
      const absenColSet = new Set(absenCols.map((c) => c.COLUMN_NAME));
      if (!absenColSet.has('kelas_id')) {
        await createdPool.query(`ALTER TABLE absensi ADD COLUMN kelas_id INT NULL AFTER user_id`);
        await createdPool.query(`ALTER TABLE absensi ADD INDEX idx_absensi_kelas_waktu (kelas_id, waktu_absen)`);
      }
      if (!absenColSet.has('keterangan')) {
        await createdPool.query(`ALTER TABLE absensi ADD COLUMN keterangan VARCHAR(100) NULL AFTER status`);
      }
      await createdPool.query(`
        UPDATE absensi a
        INNER JOIN users u ON u.id = a.user_id
        SET a.kelas_id = COALESCE(u.kelas_id, 1)
        WHERE a.kelas_id IS NULL
      `);

      pool = createdPool;
      return pool;
    } catch (err) {
      await createdPool.end().catch(() => {});
      throw formatDbError(err);
    }
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

async function ensurePool() {
  if (pool) {
    return pool;
  }
  return initDb();
}

function getPool() {
  if (!pool) {
    throw new Error(
      `Database pool belum siap. Pastikan layanan MySQL aktif di ${dbConfig.host}:${dbConfig.port} dan dapat terhubung ke database '${dbConfig.database}'.`
    );
  }
  return pool;
}

module.exports = {
  dbConfig,
  defaultZonaConfig,
  initDb,
  ensurePool,
  getPool,
};
