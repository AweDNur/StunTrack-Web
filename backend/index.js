const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const db = require('./config/db');
const { verifyToken, checkRole } = require('./middlewares/auth');
const upload = require('./middlewares/upload');
const { trainingUpload } = upload;
require('dotenv').config();

const app = express();
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',').map((origin) => origin.trim()).filter(Boolean);
app.use(cors({
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)),
}));
app.use(express.json());

const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 10;
const LOGIN_LOCK_DURATION_MS = 5 * 60 * 1000;

function loginAttemptKey(req, email) {
    return `${req.ip}:${email.toLowerCase()}`;
}

function getLoginLock(key) {
    const attempt = loginAttempts.get(key);
    if (!attempt) return null;
    if (attempt.lockedUntil && attempt.lockedUntil <= Date.now()) {
        loginAttempts.delete(key);
        return null;
    }
    return attempt;
}

function recordFailedLogin(key) {
    const attempt = getLoginLock(key) || { count: 0, lockedUntil: 0 };
    attempt.count += 1;
    if (attempt.count >= MAX_LOGIN_ATTEMPTS) attempt.lockedUntil = Date.now() + LOGIN_LOCK_DURATION_MS;
    loginAttempts.set(key, attempt);
    return attempt;
}

const uploadsDirectory = path.join(__dirname, 'uploads');
const guestUploadsDirectory = path.join(uploadsDirectory, 'guest');
const blurScript = path.join(__dirname, 'blur_faces.py');
app.use('/guest-uploads', express.static(guestUploadsDirectory));

app.get('/uploads/:filename', verifyToken, checkRole(['admin', 'volunteer']), (req, res) => {
    const filename = path.basename(req.params.filename);
    const originalPath = path.join(uploadsDirectory, filename);
    if (!fs.existsSync(originalPath)) return res.sendStatus(404);
    return res.sendFile(originalPath);
});

function createBlurredPhoto(filename) {
    const inputPath = path.join(uploadsDirectory, filename);
    const blurredFilename = `blurred-${filename}.jpg`;
    const outputPath = path.join(guestUploadsDirectory, blurredFilename);
    const pythonCandidates = process.env.PYTHON_PATH ? [process.env.PYTHON_PATH] : ['python', 'py'];
    let lastError = null;

    for (const python of pythonCandidates) {
        try {
            const args = python === 'py' ? ['-3', blurScript, inputPath, outputPath] : [blurScript, inputPath, outputPath];
            execFileSync(python, args, { stdio: 'pipe' });
            if (fs.existsSync(outputPath)) return { filename: blurredFilename, path: outputPath };
        } catch (error) {
            lastError = error;
        }
    }
    const diagnostic = lastError?.stderr?.toString?.() || lastError?.message || '';
    if (/No face detected|Unable to read image/i.test(diagnostic)) {
        const faceError = new Error('Wajah bayi belum terdeteksi. Pastikan wajah terlihat cukup jelas dan tidak terlalu kecil.');
        faceError.code = 'FACE_NOT_DETECTED';
        throw faceError;
    }
    const processingError = new Error('Gambar belum dapat diproses. Silakan coba foto lain.');
    processingError.code = 'BLUR_PROCESSING_FAILED';
    throw processingError;
}

async function backfillBlurredPhotos() {
    try {
        const [rows] = await db.query(
            'SELECT id, photo_url FROM training_data WHERE photo_url IS NOT NULL AND (blurred_photo_url IS NULL OR blurred_photo_url = "")'
        );
        for (const row of rows) {
            const originalFilename = path.basename(row.photo_url);
            const originalPath = path.join(uploadsDirectory, originalFilename);
            if (!fs.existsSync(originalPath)) continue;
            try {
                const blurred = createBlurredPhoto(originalFilename);
                await db.query('UPDATE training_data SET blurred_photo_url = ? WHERE id = ?', [`/guest-uploads/${blurred.filename}`, row.id]);
            } catch (error) {
                console.error(`Gagal membuat blur untuk training_data ${row.id}:`, error.message);
            }
        }
    } catch (error) {
        console.error('Backfill blur wajah dilewati:', error.message);
    }
}

// ==========================================
// 1. AUTHENTICATION (Semua Role)
// ==========================================
app.post('/api/auth/register', async (req, res) => {
    const { name, email, password, role } = req.body;
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        await db.query(
            'INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)',
            [name, email, hashedPassword, role]
        );
        res.status(201).json({ message: 'User berhasil didaftarkan' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const attemptKey = loginAttemptKey(req, email);
    const currentAttempt = getLoginLock(attemptKey);
    if (currentAttempt?.lockedUntil) {
        const retryAfterSeconds = Math.ceil((currentAttempt.lockedUntil - Date.now()) / 1000);
        return res.status(429).json({
            message: `Terlalu banyak percobaan login. Coba lagi dalam ${Math.ceil(retryAfterSeconds / 60)} menit.`,
            retry_after_seconds: retryAfterSeconds,
        });
    }

    try {
        const [users] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
        if (users.length === 0) {
            const attempt = recordFailedLogin(attemptKey);
            if (attempt.lockedUntil) return res.status(429).json({ message: 'Terlalu banyak percobaan login. Coba lagi dalam 5 menit.', retry_after_seconds: 300 });
            return res.status(401).json({ message: 'Email atau password terdapat kesalahan.' });
        }

        const user = users[0];
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            const attempt = recordFailedLogin(attemptKey);
            if (attempt.lockedUntil) return res.status(429).json({ message: 'Terlalu banyak percobaan login. Coba lagi dalam 5 menit.', retry_after_seconds: 300 });
            return res.status(401).json({ message: 'Email atau password terdapat kesalahan.' });
        }

        loginAttempts.delete(attemptKey);
        const token = jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1d' });
        res.json({ token, role: user.role, name: user.name, id: user.id });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// 2. GUEST & ADMIN: Konten Edukasi
// ==========================================
// Guest (Public) - Melihat konten 
app.get('/api/contents', async (req, res) => {
    try {
        const [contents] = await db.query('SELECT * FROM contents ORDER BY created_at DESC');
        res.json(contents);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Guest - Melihat kategori dan contoh dataset label AI
app.get('/api/labels', async (req, res) => {
    try {
        const gender = typeof req.query.gender === 'string' ? req.query.gender : '';
        const label = typeof req.query.label === 'string' ? req.query.label : '';
        const requestedLimit = Number.parseInt(String(req.query.limit || '5'), 10);
        const requestedOffset = Number.parseInt(String(req.query.offset || '0'), 10);
        const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 50) : 5;
        const offset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : 0;
        const conditions = ['td.blurred_photo_url IS NOT NULL'];
        const values = [];

        if (gender) {
            conditions.push('td.gender = ?');
            values.push(gender);
        }
        if (label) {
            conditions.push('td.manual_label = ?');
            values.push(label);
        }

        const whereClause = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
        const [data] = await db.query(
            `SELECT td.id, td.volunteer_id, td.gender, td.height_cm, td.weight_kg, td.head_circ_cm, td.arm_circ_cm, td.blurred_photo_url AS photo_url, td.manual_label, td.notes, td.created_at, u.name AS volunteer_name FROM training_data td LEFT JOIN users u ON u.id = td.volunteer_id${whereClause} ORDER BY td.created_at ASC, td.id ASC LIMIT ? OFFSET ?`,
            [...values, limit, offset]
        );
        const [[countRow]] = await db.query(`SELECT COUNT(*) AS total FROM training_data td${whereClause}`, values);
        const [categoryRows] = await db.query(
            'SELECT gender, manual_label AS label, COUNT(*) AS count FROM training_data WHERE blurred_photo_url IS NOT NULL GROUP BY gender, manual_label'
        );
        const total = Number(countRow.total || 0);

        res.json({
            data,
            total,
            hasMore: offset + data.length < total,
            categories: Array.isArray(categoryRows) ? categoryRows : [],
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/public/map-summary', async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT LEFT(td.region_code, 4) AS region_code, COUNT(*) AS total,
                   COALESCE(city.name, 'Kota/Kabupaten belum tersedia') AS region_name,
                   COALESCE(city.code, LEFT(td.region_code, 4)) AS city_code,
                   COALESCE(city.name, 'Kota/Kabupaten belum tersedia') AS city_name,
                   COALESCE(p.name, 'Indonesia') AS province_name,
                   COALESCE(city.latitude, p.latitude) AS latitude,
                   COALESCE(city.longitude, p.longitude) AS longitude
            FROM training_data td
            LEFT JOIN regions city ON city.code = LEFT(td.region_code, 4) AND city.level = 'city'
            LEFT JOIN regions p ON p.code = LEFT(td.region_code, 2) AND p.level = 'province'
            WHERE td.region_code IS NOT NULL AND td.region_code <> ''
            GROUP BY LEFT(td.region_code, 4), city.code, city.name, p.name, city.latitude, city.longitude, p.latitude, p.longitude
            ORDER BY total DESC
        `);
        res.json(rows.map((row) => ({
            region_code: row.region_code,
            region_name: row.region_name,
            city_code: row.city_code,
            city_name: row.city_name,
            province_name: row.province_name,
            latitude: row.latitude === null ? null : Number(row.latitude),
            longitude: row.longitude === null ? null : Number(row.longitude),
            total: Number(row.total || 0),
        })));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Admin - Menambah konten edukasi (CMS)
app.post('/api/admin/contents', verifyToken, checkRole(['admin']), upload.single('image'), async (req, res) => {
    const { title, body_text } = req.body;
    const image_url = req.file ? `/uploads/${req.file.filename}` : null;
    try {
        await db.query(
            'INSERT INTO contents (admin_id, title, body_text, image_url) VALUES (?, ?, ?, ?)',
            [req.user.id, title, body_text, image_url]
        );
        res.status(201).json({ message: 'Konten berhasil ditambahkan' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// 3. USER: Profil Bayi & Scan AI (Graph Tracking)
// ==========================================
app.get('/api/user/babies', verifyToken, checkRole(['orang_tua']), async (req, res) => {
    try {
        const [babies] = await db.query(
            'SELECT id, name, gender, birth_date FROM babies WHERE user_id = ? ORDER BY name ASC',
            [req.user.id]
        );
        res.json(babies);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/user/babies', verifyToken, checkRole(['orang_tua']), async (req, res) => {
    const { name, gender, birth_date } = req.body;
    try {
        const [existingBabies] = await db.query(
            'SELECT id FROM babies WHERE user_id = ? AND name = ? AND birth_date = ? LIMIT 1',
            [req.user.id, name, birth_date]
        );

        if (existingBabies.length > 0) {
            return res.status(200).json({
                message: 'Profil bayi sudah tersedia',
                baby_id: existingBabies[0].id,
            });
        }

        const [result] = await db.query(
            'INSERT INTO babies (user_id, name, gender, birth_date) VALUES (?, ?, ?, ?)',
            [req.user.id, name, gender, birth_date]
        );
        res.status(201).json({ message: 'Profil bayi berhasil dibuat', baby_id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/user/scans', verifyToken, checkRole(['orang_tua']), upload.single('photo'), async (req, res) => {
    const { baby_id, age_months, weight_kg, head_circ_cm, arm_circ_cm } = req.body;
    const photo_url = req.file ? `/uploads/${req.file.filename}` : null;

    const [ownedBabies] = await db.query('SELECT id FROM babies WHERE id = ? AND user_id = ? LIMIT 1', [baby_id, req.user.id]);
    if (ownedBabies.length === 0) {
        if (req.file?.filename) {
            try { fs.unlinkSync(path.join(uploadsDirectory, req.file.filename)); } catch { /* cleanup best effort */ }
        }
        return res.status(404).json({ error: 'Profil bayi tidak ditemukan.' });
    }
    
    // Hasil AI dikirim oleh frontend setelah inference berhasil.
    // Fallback ini menjaga kompatibilitas dengan request lama.
    let ai_result = req.body.ai_result || 'Normal';
    if (!req.body.ai_result) {
        if (weight_kg < 5.0 && age_months > 6) ai_result = 'Kurang Nutrisi';
        if (arm_circ_cm < 11.5) ai_result = 'Stunting';
    }

    try {
        await db.query(
            'INSERT INTO scans (baby_id, age_months, weight_kg, head_circ_cm, arm_circ_cm, photo_url, ai_result) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [baby_id, age_months, weight_kg, head_circ_cm, arm_circ_cm, photo_url, ai_result]
        );
        res.status(201).json({ message: 'Scan berhasil disave', ai_result });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/user/babies/:baby_id/scans', verifyToken, checkRole(['orang_tua']), async (req, res) => {
    try {
        const [scans] = await db.query(
            `SELECT s.id, s.age_months, s.weight_kg, s.head_circ_cm, s.arm_circ_cm,
                    s.ai_result, s.created_at
             FROM scans s
             INNER JOIN babies b ON b.id = s.baby_id
             WHERE s.baby_id = ? AND b.user_id = ?
             ORDER BY s.id DESC, s.created_at DESC`,
            [req.params.baby_id, req.user.id]
        );
        res.json(scans); 
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/regions', verifyToken, checkRole(['volunteer']), async (req, res) => {
    try {
        const parentCode = typeof req.query.parent_code === 'string' ? req.query.parent_code : null;
        if (parentCode && (!/^\d+$/.test(parentCode) || ![2, 4, 6, 10].includes(parentCode.length))) {
            return res.status(400).json({ error: 'Kode wilayah tidak valid.' });
        }
        let [regions] = await db.query(
            'SELECT code, name, level, parent_code FROM regions WHERE parent_code <=> ? ORDER BY name ASC',
            [parentCode]
        );

        // Lazy-load only the branch requested by the form. This avoids storing
        // tens of thousands of Indonesian administrative rows up front.
        if (regions.length === 0) {
            const remoteBase = 'https://www.emsifa.com/api-wilayah-indonesia/api';
            const remotePath = !parentCode
                ? 'provinces.json'
                : parentCode.length === 2
                    ? `regencies/${parentCode}.json`
                    : parentCode.length === 4
                        ? `districts/${parentCode}.json`
                        : `villages/${parentCode}.json`;
            const remoteResponse = await fetch(`${remoteBase}/${remotePath}`);
            if (!remoteResponse.ok) throw new Error('Sumber data wilayah tidak dapat diakses.');
            const remoteRegions = await remoteResponse.json();
            const level = !parentCode ? 'province' : parentCode.length === 2 ? 'city' : parentCode.length === 4 ? 'district' : 'village';
            for (const region of remoteRegions) {
                await db.query(
                    'INSERT INTO regions (code, name, level, parent_code) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), parent_code = VALUES(parent_code)',
                    [String(region.id), region.name, level, parentCode]
                );
            }
            [regions] = await db.query(
                'SELECT code, name, level, parent_code FROM regions WHERE parent_code <=> ? ORDER BY name ASC',
                [parentCode]
            );
        }
        res.json(regions);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// 4. VOLUNTEER & ADMIN: Training Data AI
// ==========================================
function handleTrainingUpload(req, res, next) {
    trainingUpload.single('photo')(req, res, (error) => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ code: error.code, error: 'Ukuran foto maksimal 5 MB.' });
        }
        if (error.code === 'INVALID_FILE_TYPE') {
            return res.status(415).json({ code: error.code, error: error.message });
        }
        return res.status(400).json({ code: 'UPLOAD_INVALID', error: 'Foto tidak dapat diunggah.' });
    });
}

app.post('/api/volunteer/training', verifyToken, checkRole(['volunteer']), handleTrainingUpload, async (req, res) => {
    // Tambahkan gender di req.body
    const { region_code, gender, height_cm, weight_kg, head_circ_cm, arm_circ_cm, manual_label, notes } = req.body;
    const measurements = [height_cm, weight_kg, head_circ_cm, arm_circ_cm].map((value) => { if (value === undefined || value === null || String(value).trim() === '') return null; const number = Number(value); return Number.isFinite(number) && number >= 0 ? number : null; });
    const photo_url = req.file ? `/uploads/${req.file.filename}` : null;

    if (!photo_url) return res.status(400).json({ message: 'Foto wajib diunggah untuk keperluan training' });

    try {
        const blurred = createBlurredPhoto(req.file.filename);
        await db.query(
            // Tambahkan gender ke query INSERT
            'INSERT INTO training_data (volunteer_id, region_code, gender, height_cm, weight_kg, head_circ_cm, arm_circ_cm, photo_url, blurred_photo_url, manual_label, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [req.user.id, region_code || null, gender, ...measurements, photo_url, `/guest-uploads/${blurred.filename}`, manual_label, notes]
        );
        res.status(201).json({ message: 'Data training berhasil disubmit' });
    } catch (err) {
        if (req.file?.filename) {
            try { fs.unlinkSync(path.join(uploadsDirectory, req.file.filename)); } catch { /* cleanup best effort */ }
        }
        if (err.code === 'FACE_NOT_DETECTED') {
            return res.status(422).json({ code: err.code, error: err.message });
        }
        console.error('Training data upload gagal:', err.message);
        res.status(500).json({ code: 'UPLOAD_FAILED', error: 'Foto belum dapat diproses. Silakan coba lagi.' });
    }
});

// ==========================================
// 5. ABOUT WEB (CMS)
// ==========================================

// Guest / Public - Melihat isi halaman About
app.get('/api/about', async (req, res) => {
    try {
        const [rows] = await db.query('SELECT content, the_site, story, credits, people, papers, press, updated_at FROM about_web WHERE id = 1');
        if (rows.length === 0) {
            return res.json({ content: 'Belum ada informasi about.', sections: {} });
        }
        const row = rows[0];
        res.json({
            content: row.content || '',
            sections: {
                main: row.content || '',
                theSite: row.the_site || '',
                story: row.story || '',
                credits: row.credits || '',
                people: row.people || '',
                papers: row.papers || '',
                press: row.press || '',
            },
            updated_at: row.updated_at,
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Admin - Memperbarui konten halaman About
app.put('/api/admin/about', verifyToken, checkRole(['admin']), async (req, res) => {
    const { content, the_site, story, credits, people, papers, press } = req.body;
    
    if (!content) return res.status(400).json({ message: 'Konten tidak boleh kosong' });

    try {
        // Menggunakan teknik "INSERT ON DUPLICATE KEY UPDATE"
        // Artinya: Jika id=1 belum ada, buat baru. Jika sudah ada, cukup update kontennya.
        await db.query(
            `INSERT INTO about_web (id, content, the_site, story, credits, people, papers, press)
             VALUES (1, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               content = VALUES(content),
               the_site = VALUES(the_site),
               story = VALUES(story),
               credits = VALUES(credits),
               people = VALUES(people),
               papers = VALUES(papers),
               press = VALUES(press)`,
            [content, the_site || '', story || '', credits || '', people || '', papers || '', press || '']
        );
        res.json({ message: 'Konten About Web berhasil diperbarui!' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Volunteer - Melihat history data training yang dia upload sendiri
app.get('/api/volunteer/training/history', verifyToken, checkRole(['volunteer']), async (req, res) => {
    try {
        // req.user.id didapat otomatis dari token jwt saat volunteer login
        const [data] = await db.query(
            `SELECT td.*,
                    village.name AS village_name,
                    district.name AS district_name,
                    city.name AS city_name,
                    province.name AS province_name
             FROM training_data td
             LEFT JOIN regions village ON village.code = td.region_code AND village.level = 'village'
             LEFT JOIN regions district ON district.code = village.parent_code AND district.level = 'district'
             LEFT JOIN regions city ON city.code = district.parent_code AND city.level = 'city'
             LEFT JOIN regions province ON province.code = city.parent_code AND province.level = 'province'
             WHERE td.volunteer_id = ?
             ORDER BY td.created_at DESC, td.id DESC`,
            [req.user.id] 
        );
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/volunteer/leaderboard', verifyToken, checkRole(['volunteer']), async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT u.id, u.name, COUNT(td.id) AS contribution_count
            FROM users u
            LEFT JOIN training_data td ON td.volunteer_id = u.id
            WHERE u.role = 'volunteer'
            GROUP BY u.id, u.name
            ORDER BY contribution_count DESC, u.name ASC
        `);
        const leaderboard = rows.map((row, index) => ({
            rank: index + 1,
            id: row.id,
            name: row.name,
            contribution_count: Number(row.contribution_count || 0),
        }));
        const current = leaderboard.find((item) => Number(item.id) === Number(req.user.id));
        res.json({ leaderboard, current_rank: current?.rank || null, current_contribution_count: current?.contribution_count || 0 });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/leaderboard', verifyToken, checkRole(['admin']), async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT u.id, u.name, u.email, COUNT(td.id) AS contribution_count,
                   MAX(td.created_at) AS latest_contribution
            FROM users u
            LEFT JOIN training_data td ON td.volunteer_id = u.id
            WHERE u.role = 'volunteer'
            GROUP BY u.id, u.name, u.email
            ORDER BY contribution_count DESC, u.name ASC
        `);
        res.json(rows.map((row, index) => ({
            rank: index + 1,
            id: row.id,
            name: row.name,
            email: row.email,
            contribution_count: Number(row.contribution_count || 0),
            latest_contribution: row.latest_contribution,
        })));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Admin - Ringkasan akun orang tua dan histori scan bayi
app.get('/api/admin/parents', verifyToken, checkRole(['admin']), async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT
                u.id AS parent_id,
                u.name AS parent_name,
                u.email AS parent_email,
                b.id AS baby_id,
                b.name AS baby_name,
                b.gender AS baby_gender,
                b.birth_date,
                s.id AS scan_id,
                s.age_months,
                s.weight_kg,
                s.head_circ_cm,
                s.arm_circ_cm,
                s.ai_result,
                s.created_at AS scan_created_at
            FROM users u
            LEFT JOIN babies b ON b.user_id = u.id
            LEFT JOIN scans s ON s.baby_id = b.id
            WHERE u.role = 'orang_tua'
            ORDER BY u.name ASC, b.name ASC, s.created_at DESC, s.id DESC
        `);

        const parentsById = new Map();
        let stuntingScans = 0;
        let totalScans = 0;

        const getIsStunting = (value) => {
            if (value === null || value === undefined || value === '') return false;
            try {
                const parsed = typeof value === 'string' ? JSON.parse(value) : value;
                if (parsed && typeof parsed.is_stunting === 'boolean') return parsed.is_stunting;
            } catch {
                // ai_result lama dapat berupa teks biasa.
            }
            const text = String(value).toLowerCase();
            return text.includes('stunting') && !text.includes('tidak stunting') && !text.includes('not stunting');
        };

        for (const row of rows) {
            if (!parentsById.has(row.parent_id)) {
                parentsById.set(row.parent_id, {
                    id: row.parent_id,
                    name: row.parent_name,
                    email: row.parent_email,
                    children: [],
                });
            }
            const parent = parentsById.get(row.parent_id);
            if (row.baby_id === null) continue;

            let child = parent.children.find((item) => item.id === row.baby_id);
            if (!child) {
                child = {
                    id: row.baby_id,
                    name: row.baby_name,
                    gender: row.baby_gender,
                    birth_date: row.birth_date,
                    scans: [],
                };
                parent.children.push(child);
            }

            if (row.scan_id !== null) {
                const isStunting = getIsStunting(row.ai_result);
                child.scans.push({
                    id: row.scan_id,
                    age_months: row.age_months,
                    weight_kg: row.weight_kg,
                    head_circ_cm: row.head_circ_cm,
                    arm_circ_cm: row.arm_circ_cm,
                    ai_result: row.ai_result,
                    is_stunting: isStunting,
                    created_at: row.scan_created_at,
                });
                totalScans += 1;
                if (isStunting) stuntingScans += 1;
            }
        }

        res.json({
            summary: {
                parents: parentsById.size,
                stunting: stuntingScans,
                not_stunting: totalScans - stuntingScans,
            },
            parents: Array.from(parentsById.values()),
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/training', verifyToken, checkRole(['admin']), async (req, res) => {
    try {
        const gender = typeof req.query.gender === 'string' ? req.query.gender : '';
        const label = typeof req.query.label === 'string' ? req.query.label : '';
        const volunteerId = Number.parseInt(String(req.query.volunteer_id || ''), 10);
        const requestedLimit = Number.parseInt(String(req.query.limit || '5'), 10);
        const requestedOffset = Number.parseInt(String(req.query.offset || '0'), 10);
        const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 50) : 5;
        const offset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : 0;
        const conditions = [];
        const values = [];

        if (gender) {
            conditions.push('td.gender = ?');
            values.push(gender);
        }
        if (label) {
            conditions.push('td.manual_label = ?');
            values.push(label);
        }
        if (Number.isFinite(volunteerId) && volunteerId > 0) {
            conditions.push('td.volunteer_id = ?');
            values.push(volunteerId);
        }

        const whereClause = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
        const [data] = await db.query(
            `SELECT td.*, u.name AS volunteer_name,
                    village.name AS village_name,
                    district.name AS district_name,
                    city.name AS city_name,
                    province.name AS province_name
             FROM training_data td
             LEFT JOIN users u ON u.id = td.volunteer_id
             LEFT JOIN regions village ON village.code = td.region_code AND village.level = 'village'
             LEFT JOIN regions district ON district.code = village.parent_code AND district.level = 'district'
             LEFT JOIN regions city ON city.code = district.parent_code AND city.level = 'city'
             LEFT JOIN regions province ON province.code = city.parent_code AND province.level = 'province'${whereClause}
             ORDER BY td.created_at ASC, td.id ASC LIMIT ? OFFSET ?`,
            [...values, limit, offset]
        );
        const [[countRow]] = await db.query(`SELECT COUNT(*) AS total FROM training_data td${whereClause}`, values);
        const [categoryRows] = await db.query(
            'SELECT gender, manual_label AS label, COUNT(*) AS count FROM training_data GROUP BY gender, manual_label'
        );
        const total = Number(countRow.total || 0);
        const categories = Array.isArray(categoryRows) ? categoryRows : [];

        res.json({ data, total, hasMore: offset + data.length < total, categories });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// START SERVER
// ==========================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server StunTrack berjalan di http://localhost:${PORT}`);
    void backfillBlurredPhotos();
});
