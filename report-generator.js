const zlib = require('zlib');
const crypto = require('crypto');

function sanitizeAscii(str) {
  return String(str == null ? '' : str)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
}

function escapePdfText(str) {
  return sanitizeAscii(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function truncateText(str, maxLen) {
  const s = sanitizeAscii(str);
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(0, maxLen - 3)) + '...';
}

function escapeXml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSha256Metadata(meta) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(meta))
    .digest('hex')
    .toUpperCase();
}

/**
 * Menghasilkan dokumen PDF A4 valid (PDF 1.4) berisi kop sekolah SMAN 1 Dayeuhkolot,
 * ringkasan metrik kehadiran, tabel log absensi, dan metadata verifikasi SHA-256.
 */
function buildAttendancePdf({
  schoolName = 'SMAN 1 Dayeuhkolot',
  periodeLabel,
  filterLabel,
  guruNama,
  guruEmail,
  printedAtWib,
  summary,
  rows,
  sha256Hash,
}) {
  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const marginX = 36;
  const contentWidth = pageWidth - marginX * 2;
  const rowsPerFirstPage = 21;
  const rowsPerNextPage = 29;

  const pagesRows = [];
  if (!rows || rows.length === 0) {
    pagesRows.push([]);
  } else {
    pagesRows.push(rows.slice(0, rowsPerFirstPage));
    for (let i = rowsPerFirstPage; i < rows.length; i += rowsPerNextPage) {
      pagesRows.push(rows.slice(i, i + rowsPerNextPage));
    }
  }

  const totalPages = pagesRows.length;
  const colPositions = [
    marginX + 6,    // No
    marginX + 32,   // Nama Siswa
    marginX + 168,  // Kelas
    marginX + 244,  // Tanggal
    marginX + 314,  // Jam
    marginX + 370,  // Jarak
    marginX + 414,  // Status
    marginX + 462,  // Keterangan
  ];

  function drawTableHeader(cmds, y) {
    cmds.push(`0.98 0.91 0.93 rg`);
    cmds.push(`${marginX} ${y - 16} ${contentWidth} 22 re f`);
    cmds.push(`0.75 0.07 0.24 rg`);
    cmds.push(`BT /F2 8.5 Tf`);
    const headers = ['NO', 'NAMA SISWA', 'KELAS', 'TANGGAL', 'JAM WIB', 'JARAK', 'STATUS', 'KETERANGAN'];
    headers.forEach((h, idx) => {
      cmds.push(`1 0 0 1 ${colPositions[idx]} ${y - 9} Tm (${escapePdfText(h)}) Tj`);
    });
    cmds.push('ET');
  }

  const pageStreams = pagesRows.map((chunk, pageIdx) => {
    const cmds = [];
    let cursorY = pageHeight - 38;

    if (pageIdx === 0) {
      // Top Crimson Header Banner
      cmds.push(`0.75 0.07 0.24 rg`);
      cmds.push(`${marginX} ${cursorY - 56} ${contentWidth} 62 re f`);

      cmds.push(`1 1 1 rg`);
      cmds.push(`BT /F2 14 Tf 1 0 0 1 ${marginX + 16} ${cursorY - 18} Tm (${escapePdfText(schoolName.toUpperCase())}) Tj ET`);
      cmds.push(`BT /F1 9.5 Tf 1 0 0 1 ${marginX + 16} ${cursorY - 34} Tm (${escapePdfText('LAPORAN REKAPITULASI KEHADIRAN SISWA - SISTEM ABSENSI GPS TRACELY')}) Tj ET`);
      cmds.push(`BT /F1 8 Tf 1 0 0 1 ${marginX + 16} ${cursorY - 48} Tm (${escapePdfText('Zona Geofence Resmi: ' + schoolName + ' (Radius Maksimal 50 Meter)')}) Tj ET`);

      cursorY -= 72;

      // Metadata Panel
      cmds.push(`0.99 0.96 0.97 rg`);
      cmds.push(`${marginX} ${cursorY - 68} ${contentWidth} 68 re f`);
      cmds.push(`0.92 0.84 0.86 RG 0.8 w ${marginX} ${cursorY - 68} ${contentWidth} 68 re S`);

      cmds.push(`0.15 0.15 0.18 rg`);
      cmds.push(`BT /F2 9 Tf 1 0 0 1 ${marginX + 12} ${cursorY - 17} Tm (${escapePdfText('Periode Laporan : ' + periodeLabel)}) Tj ET`);
      cmds.push(`BT /F1 8.5 Tf 1 0 0 1 ${marginX + 12} ${cursorY - 32} Tm (${escapePdfText('Filter Cakupan  : ' + filterLabel)}) Tj ET`);
      cmds.push(`BT /F1 8.5 Tf 1 0 0 1 ${marginX + 12} ${cursorY - 47} Tm (${escapePdfText('Dicetak Oleh    : ' + guruNama + ' (' + guruEmail + ')')}) Tj ET`);
      cmds.push(`BT /F1 8 Tf 1 0 0 1 ${marginX + 12} ${cursorY - 61} Tm (${escapePdfText('Waktu Cetak     : ' + printedAtWib + '   |   SHA-256: ' + sha256Hash.slice(0, 24) + '...')}) Tj ET`);

      cursorY -= 82;

      // Summary Row (3 KPI boxes)
      const boxW = (contentWidth - 16) / 3;
      const kpis = [
        { label: 'TOTAL LOG TERSIMPAN', val: `${summary.total_log} Sesi` },
        { label: 'SISWA HADIR UNIK', val: `${summary.siswa_hadir} / ${summary.total_siswa} Siswa` },
        { label: 'TINGKAT KEHADIRAN', val: `${summary.tingkat_hadir}%` },
      ];
      kpis.forEach((k, idx) => {
        const bx = marginX + idx * (boxW + 8);
        cmds.push(`0.97 0.97 0.98 rg ${bx} ${cursorY - 40} ${boxW} 40 re f`);
        cmds.push(`0.89 0.89 0.91 RG 0.6 w ${bx} ${cursorY - 40} ${boxW} 40 re S`);
        cmds.push(`0.42 0.45 0.5 rg BT /F2 7.5 Tf 1 0 0 1 ${bx + 10} ${cursorY - 14} Tm (${escapePdfText(k.label)}) Tj ET`);
        cmds.push(`0.75 0.07 0.24 rg BT /F2 12 Tf 1 0 0 1 ${bx + 10} ${cursorY - 31} Tm (${escapePdfText(k.val)}) Tj ET`);
      });

      cursorY -= 58;
    } else {
      cmds.push(`0.75 0.07 0.24 rg BT /F2 10 Tf 1 0 0 1 ${marginX} ${cursorY - 10} Tm (${escapePdfText(schoolName + ' - Lanjutan Laporan Kehadiran')}) Tj ET`);
      cursorY -= 26;
    }

    drawTableHeader(cmds, cursorY);
    cursorY -= 22;

    if (chunk.length === 0) {
      cmds.push(`0.45 0.45 0.5 rg BT /F1 9.5 Tf 1 0 0 1 ${marginX + 12} ${cursorY - 18} Tm (${escapePdfText('Tidak ada data log absensi pada rentang waktu dan filter yang dipilih.')}) Tj ET`);
    } else {
      chunk.forEach((row, idx) => {
        const rowNum = pageIdx === 0 ? idx + 1 : rowsPerFirstPage + (pageIdx - 1) * rowsPerNextPage + idx + 1;
        if (idx % 2 === 1) {
          cmds.push(`0.99 0.97 0.98 rg ${marginX} ${cursorY - 15} ${contentWidth} 19 re f`);
        }
        cmds.push(`0.93 0.89 0.90 RG 0.4 w ${marginX} ${cursorY - 15} m ${marginX + contentWidth} ${cursorY - 15} l S`);
        cmds.push(`0.12 0.12 0.15 rg BT /F1 8.2 Tf`);
        const vals = [
          String(rowNum),
          truncateText(row.nama, 24),
          truncateText(row.nama_kelas, 13),
          truncateText(row.tanggal_slash_full, 11),
          truncateText(row.jam_masuk + ' WIB', 10),
          `${row.jarak_meter} m`,
          String(row.status || 'hadir').toUpperCase(),
          truncateText(row.keterangan || 'Tepat Waktu', 18),
        ];
        vals.forEach((v, cIdx) => {
          cmds.push(`1 0 0 1 ${colPositions[cIdx]} ${cursorY - 10} Tm (${escapePdfText(v)}) Tj`);
        });
        cmds.push('ET');
        cursorY -= 19;
      });
    }

    // Footer
    cmds.push(`0.55 0.55 0.6 rg BT /F1 7.5 Tf`);
    cmds.push(`1 0 0 1 ${marginX} 26 Tm (${escapePdfText('Dokumen resmi TRACELY - ' + schoolName + ' | Verifikasi SHA-256: ' + sha256Hash.slice(0, 32))}) Tj`);
    cmds.push(`1 0 0 1 ${pageWidth - marginX - 65} 26 Tm (${escapePdfText(`Halaman ${pageIdx + 1} / ${totalPages}`)}) Tj`);
    cmds.push('ET');

    return cmds.join('\n');
  });

  // Assemble PDF objects
  // 1: Catalog, 2: Pages, 3: Font Helvetica, 4: Font Helvetica-Bold
  // Then for each page: Page obj + Content stream obj
  const objects = [];
  const pageObjNums = [];

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  // Placeholder for obj 2 (Pages)
  objects.push('');
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`);
  objects.push(`4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`);

  let nextObjNum = 5;
  pageStreams.forEach((streamText) => {
    const pageObjNum = nextObjNum++;
    const contentObjNum = nextObjNum++;
    pageObjNums.push(pageObjNum);

    const streamBytes = Buffer.byteLength(streamText, 'latin1');
    objects.push(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
    );
    objects.push(
      `${contentObjNum} 0 obj\n<< /Length ${streamBytes} >>\nstream\n${streamText}\nendstream\nendobj\n`
    );
  });

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj\n`;

  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets = [0]; // obj 0 free
  let currentOffset = chunks[0].length;

  for (const objStr of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(objStr, 'latin1');
    chunks.push(buf);
    currentOffset += buf.length;
  }

  const xrefOffset = currentOffset;
  let xrefStr = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xrefStr += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefStr, 'latin1'));

  return Buffer.concat(chunks);
}

// --- Pure JS CRC32 + Minimal ZIP Builder for valid .xlsx ---
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header sig
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function colLetter(indexZeroBased) {
  let n = indexZeroBased;
  let res = '';
  while (n >= 0) {
    res = String.fromCharCode((n % 26) + 65) + res;
    n = Math.floor(n / 26) - 1;
  }
  return res;
}

function xmlRow(rowNum, cells, styleIndex = 0) {
  const cellsXml = cells
    .map((val, cIdx) => {
      const ref = `${colLetter(cIdx)}${rowNum}`;
      const sAttr = styleIndex ? ` s="${styleIndex}"` : '';
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}"${sAttr}><v>${val}</v></c>`;
      }
      return `<c r="${ref}"${sAttr} t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
    })
    .join('');
  return `<row r="${rowNum}">${cellsXml}</row>`;
}

/**
 * Menghasilkan file Excel .XLSX valid (OOXML) berisi laporan kehadiran siswa.
 */
function buildAttendanceXlsx({
  schoolName = 'SMAN 1 Dayeuhkolot',
  periodeLabel,
  filterLabel,
  guruNama,
  guruEmail,
  printedAtWib,
  summary,
  rows,
  sha256Hash,
}) {
  const sheetRows = [];
  sheetRows.push(xmlRow(1, [`LAPORAN REKAPITULASI KEHADIRAN SISWA - ${schoolName}`], 1));
  sheetRows.push(xmlRow(2, [`Periode: ${periodeLabel}`, '', `Filter: ${filterLabel}`], 0));
  sheetRows.push(xmlRow(3, [`Dicetak Oleh: ${guruNama} (${guruEmail})`, '', `Waktu Cetak: ${printedAtWib}`], 0));
  sheetRows.push(xmlRow(4, [`Total Log: ${summary.total_log}`, `Siswa Hadir: ${summary.siswa_hadir}/${summary.total_siswa}`, `Tingkat Hadir: ${summary.tingkat_hadir}%`, `SHA-256: ${sha256Hash}`], 0));
  sheetRows.push(xmlRow(5, [], 0));

  const headers = [
    'No',
    'Nama Siswa',
    'Email',
    'Kelas',
    'Tanggal',
    'Jam Masuk (WIB)',
    'Lokasi Geofence',
    'Jarak (m)',
    'Latitude',
    'Longitude',
    'Status',
    'Keterangan',
  ];
  sheetRows.push(xmlRow(6, headers, 2));

  (rows || []).forEach((r, idx) => {
    sheetRows.push(
      xmlRow(
        7 + idx,
        [
          idx + 1,
          r.nama || '',
          r.email || '',
          r.nama_kelas || '',
          r.tanggal_slash_full || '',
          `${r.jam_masuk || ''} WIB`,
          r.lokasi || schoolName,
          Number(r.jarak_meter || 0),
          String(r.latitude ?? ''),
          String(r.longitude ?? ''),
          String(r.status || 'hadir').toUpperCase(),
          r.keterangan || 'Tepat Waktu',
        ],
        3
      )
    );
  });

  const worksheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="6" customWidth="1"/>
    <col min="2" max="2" width="24" customWidth="1"/>
    <col min="3" max="3" width="26" customWidth="1"/>
    <col min="4" max="4" width="16" customWidth="1"/>
    <col min="5" max="5" width="14" customWidth="1"/>
    <col min="6" max="6" width="16" customWidth="1"/>
    <col min="7" max="7" width="22" customWidth="1"/>
    <col min="8" max="8" width="12" customWidth="1"/>
    <col min="9" max="10" width="14" customWidth="1"/>
    <col min="11" max="11" width="12" customWidth="1"/>
    <col min="12" max="12" width="20" customWidth="1"/>
  </cols>
  <sheetData>
    ${sheetRows.join('\n    ')}
  </sheetData>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FFBE123C"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFBE123C"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE5E7EB"/></left>
      <right style="thin"><color rgb="FFE5E7EB"/></right>
      <top style="thin"><color rgb="FFE5E7EB"/></top>
      <bottom style="thin"><color rgb="FFE5E7EB"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Rekap Kehadiran" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZip([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: worksheetXml },
  ]);
}

function buildAttendanceCsv({ rows, schoolName = 'SMAN 1 Dayeuhkolot' }) {
  const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const header = [
    'No',
    'Nama Siswa',
    'Email',
    'Kelas',
    'Tanggal',
    'Jam Masuk (WIB)',
    'Lokasi',
    'Jarak (m)',
    'Status',
    'Keterangan',
  ].map(esc).join(',');

  const lines = (rows || []).map((r, i) =>
    [
      i + 1,
      r.nama || '',
      r.email || '',
      r.nama_kelas || '',
      r.tanggal_slash_full || '',
      `${r.jam_masuk || ''} WIB`,
      r.lokasi || schoolName,
      r.jarak_meter || 0,
      String(r.status || 'hadir').toUpperCase(),
      r.keterangan || 'Tepat Waktu',
    ].map(esc).join(',')
  );

  return Buffer.from('\uFEFF' + [header, ...lines].join('\r\n'), 'utf8');
}

module.exports = {
  buildSha256Metadata,
  buildAttendancePdf,
  buildAttendanceXlsx,
  buildAttendanceCsv,
};
