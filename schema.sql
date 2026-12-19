-- Schema lengkap untuk Sistem Absensi Berbasis GPS (TRACELY)
CREATE DATABASE IF NOT EXISTS web_tracely
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE web_tracely;

CREATE TABLE IF NOT EXISTS kelas (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nama_kelas VARCHAR(100) NOT NULL UNIQUE,
    jumlah_siswa INT NOT NULL DEFAULT 32,
    ikon VARCHAR(30) NOT NULL DEFAULT 'cap',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT IGNORE INTO kelas (id, nama_kelas, jumlah_siswa, ikon) VALUES
    (1, '10 A', 32, 'cap'),
    (2, '10 B', 34, 'sigma'),
    (3, '10 C', 32, 'calc'),
    (4, '10 D', 32, 'cap');

CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nama VARCHAR(100) NOT NULL,
    email VARCHAR(100) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    role ENUM('siswa', 'guru') NOT NULL,
    kelas_id INT NULL DEFAULT 1,
    otp_code VARCHAR(6) NULL,
    otp_expires_at DATETIME NULL,
    is_verified TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT IGNORE INTO users (nama, email, password, role, kelas_id, otp_code, otp_expires_at, is_verified) VALUES
    ('Helfi Anore', 'Helfi.guru@email.com', 'password123', 'guru', 1, NULL, NULL, 1),
    ('Jaka Ahmad', 'jaka.guru@email.com', 'password123', 'guru', 2, NULL, NULL, 1),
    ('Raka Pratama', 'raka.siswa@email.com', 'password123', 'siswa', 1, NULL, NULL, 1),
    ('Nadia Kusuma', 'nadia.siswa@email.com', 'password123', 'siswa', 1, NULL, NULL, 1),
    ('Fajar Nugroho', 'fajar.siswa@email.com', 'password123', 'siswa', 1, NULL, NULL, 1),
    ('Sinta Dewi', 'sinta.siswa@email.com', 'password123', 'siswa', 1, NULL, NULL, 1),
    ('Dimas Saputra', 'dimas.siswa@email.com', 'password123', 'siswa', 1, NULL, NULL, 1);

CREATE TABLE IF NOT EXISTS lokasi_absen (
    id INT AUTO_INCREMENT PRIMARY KEY,
    nama_lokasi VARCHAR(100) NOT NULL,
    latitude DECIMAL(10, 8) NOT NULL,
    longitude DECIMAL(11, 8) NOT NULL,
    radius_meter INT NOT NULL DEFAULT 50
);

INSERT INTO lokasi_absen (id, nama_lokasi, latitude, longitude, radius_meter)
VALUES (1, 'SMAN 1 Dayeuhkolot', -6.97650000, 107.63050000, 50)
ON DUPLICATE KEY UPDATE
    nama_lokasi = VALUES(nama_lokasi),
    latitude = VALUES(latitude),
    longitude = VALUES(longitude),
    radius_meter = VALUES(radius_meter);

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
);
