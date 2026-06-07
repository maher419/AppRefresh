/**
 * مدير تحديثات البرامج — server.js v2.0
 * إصلاحات: أمان، SSE، معالجة أخطاء، rate limiting
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');

const PORT = 3777;

// ========== RATE LIMITING ==========
const rateLimits = new Map(); // endpoint -> last call timestamp
const RATE_LIMIT_MS = 30000; // 30 ثانية بين كل فحص

function isRateLimited(key) {
    const last = rateLimits.get(key);
    if (!last) return false;
    return (Date.now() - last) < RATE_LIMIT_MS;
}

function setRateLimit(key) {
    rateLimits.set(key, Date.now());
}

// ========== INPUT VALIDATION ==========
// Whitelist: أحرف وأرقام ونقط وشرطات فقط (مناسب لـ winget IDs)
const SAFE_ID_REGEX = /^[a-zA-Z0-9.\-_À-ÿ\u0600-\u06FF\s]{1,200}$/;

function isSafeInput(input) {
    if (!input || typeof input !== 'string') return false;
    // رفض أي محارف خطرة
    // ملاحظة: < و > آمنان هنا لأننا نستخدم spawn() مع args array وليس shell string
    const dangerousChars = ['"', "'", '`', ';', '&', '|', '$', '\\', '(', ')', '{', '}', '!'];
    if (dangerousChars.some(c => input.includes(c))) return false;
    return SAFE_ID_REGEX.test(input.trim());
}

// ========== MIME TYPES ==========
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.js':   'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png':  'image/png',
    '.ico':  'image/x-icon',
    '.svg':  'image/svg+xml',
};

// ========== SERVE STATIC FILES ==========
function serveFile(res, filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';

    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('الملف غير موجود');
            return;
        }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
    });
}

// ========== JSON RESPONSE HELPERS ==========
function sendJson(res, statusCode, data) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

// ========== RUN COMMAND (read-only, blocking OK for check) ==========
function runCommand(command) {
    try {
        const output = execSync(command, {
            encoding: 'buffer',   // buffer لتجنب مشاكل الـ encoding
            timeout: 120000,
            maxBuffer: 10 * 1024 * 1024,
            windowsHide: true,
        });
        // تحويل buffer إلى string مع دعم UTF-8 و Windows-1256
        let text = '';
        try { text = output.toString('utf8'); } 
        catch { text = output.toString('latin1'); }
        return { success: true, data: text };
    } catch (error) {
        // execSync يرمي exception عند exit code != 0
        // لكن winget يعيد exit code 0 حتى لو لم توجد تحديثات
        // نعتبر وجود stdout نجاحاً جزئياً
        let stdout = '';
        if (error.stdout) {
            try { stdout = error.stdout.toString('utf8'); }
            catch { stdout = error.stdout.toString('latin1'); }
        }
        let stderr = '';
        if (error.stderr) {
            try { stderr = error.stderr.toString('utf8'); }
            catch { stderr = error.stderr.toString('latin1'); }
        }
        
        if (stdout && stdout.trim().length > 0) {
            // يوجد خرج — اعتبره نجاحاً جزئياً
            return { success: true, data: stdout, stderr };
        }
        return { success: false, data: '', error: stderr || error.message };
    }
}

// ========== PARSE WINGET OUTPUT ==========
function parseWingetOutput(output) {
    if (!output || typeof output !== 'string') return [];

    const lines = output.split(/\r?\n/);
    const programs = [];

    // مواضع الأعمدة مستخرجة من سطر الرأس
    let cols = null;     // { name, id, version, available, source }
    let pastSeparator = false;

    for (let i = 0; i < lines.length; i++) {
        // إزالة محارف التحكم (ANSI escape codes) من winget
        const line = lines[i].replace(/\x1b\[[0-9;]*m/g, '').trimEnd();

        // ===== العثور على سطر الرأس =====
        if (!cols &&
            /\bName\b/.test(line) &&
            /\bId\b/.test(line) &&
            /\bVersion\b/.test(line)) {

            const nameIdx      = line.indexOf('Name');
            const idIdx        = line.indexOf('Id');
            const versionIdx   = line.indexOf('Version');
            const availableIdx = line.indexOf('Available');
            const sourceIdx    = line.indexOf('Source');

            // التحقق من أن الأعمدة بالترتيب المنطقي
            if (nameIdx >= 0 && idIdx > nameIdx && versionIdx > idIdx) {
                cols = { name: nameIdx, id: idIdx, version: versionIdx, available: availableIdx, source: sourceIdx };
            }
            continue;
        }

        if (!cols) continue;

        // ===== تخطي خط الفصل =====
        if (!pastSeparator) {
            if (/^[-─]{3,}/.test(line.trim())) {
                pastSeparator = true;
            }
            continue;
        }

        // ===== إيقاف عند خط فصل آخر أو نهاية الجدول =====
        if (/^[-─═]{3,}/.test(line.trim())) break;

        // ===== تخطي الأسطر الفارغة وأسطر الملاحظات =====
        const trimmed = line.trim();
        if (!trimmed ||
            /^(Épinglé|Pin|Tiers|Failed|There is|For non-admin|No installed|\d+ package)/i.test(trimmed) ||
            trimmed.includes('No installed package found') ||
            trimmed.includes('upgrades available') ||
            trimmed.includes('--include-unknown')) {
            continue;
        }

        // ===== استخراج الحقول بالمواضع الدقيقة =====
        function getField(start, end) {
            if (start < 0 || start >= line.length) return '';
            const raw = end > start ? line.slice(start, end) : line.slice(start);
            return raw.trim();
        }

        const name = getField(cols.name, cols.id)
                        .replace(/^[─|/\\]\s*/, '')   // حذف محارف المؤشر الدوار
                        .trim();

        const id = getField(cols.id, cols.version)
                      .replace(/\s*[<>=!]+\s*[\d.]+.*$/, '')  // حذف قيود الإصدار
                      .trim();

        const currentVersion = cols.available > 0
            ? getField(cols.version, cols.available)
            : getField(cols.version, cols.source > 0 ? cols.source : cols.version + 30);

        const availableVersion = cols.available > 0
            ? getField(cols.available, cols.source > 0 ? cols.source : cols.available + 30)
                .replace(/^[<>=!]+\s*/, '')   // حذف < أو > في بداية الإصدار المتاح
                .trim()
            : '';

        const source = cols.source > 0 ? getField(cols.source, -1) : '';

        // تجاهل صفوف غير صالحة
        if (!name || name.length <= 1 || name.toLowerCase() === 'name') continue;
        if (!availableVersion && !id) continue;

        programs.push({
            name,
            id,
            currentVersion,
            availableVersion: availableVersion || currentVersion,
            source
        });
    }

    return programs;
}

// ========== HTTP SERVER ==========
const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = url.pathname;

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', 'http://localhost:' + PORT);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    // ===== API: Health check =====
    if (pathname === '/api/ping') {
        sendJson(res, 200, { status: 'ok', message: 'الخادم يعمل', version: '2.0' });
        return;
    }

    // ===== API: Check updates =====
    if (pathname === '/api/check-updates' && req.method === 'GET') {
        if (isRateLimited('check-updates')) {
            const remaining = Math.ceil((RATE_LIMIT_MS - (Date.now() - rateLimits.get('check-updates'))) / 1000);
            sendJson(res, 429, {
                success: false,
                error: `يرجى الانتظار ${remaining} ثانية قبل البحث مرة أخرى`
            });
            return;
        }

        console.log('[API] Checking for updates...');
        setRateLimit('check-updates');

        const result = runCommand('winget upgrade --accept-source-agreements');

        if (!result.success) {
            sendJson(res, 500, { success: false, error: result.error || 'فشل تشغيل أمر winget' });
            return;
        }

        const programs = parseWingetOutput(result.data);
        console.log(`[API] Found ${programs.length} programs with updates`);

        sendJson(res, 200, {
            success: true,
            count: programs.length,
            programs: programs,
            checkedAt: new Date().toISOString()
        });
        return;
    }

    // ===== API: Update via SSE stream =====
    if (pathname === '/api/update-stream' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            let parsed;
            try { parsed = JSON.parse(body); }
            catch {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, error: 'JSON غير صالح' }));
                return;
            }

            const { programs: programList } = parsed;

            if (!Array.isArray(programList) || programList.length === 0) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, error: 'لم يتم تحديد برامج' }));
                return;
            }

            // التحقق من أمان جميع المدخلات
            for (const prog of programList) {
                if (prog.id && !isSafeInput(prog.id)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, error: `معرّف غير صالح: ${prog.id}` }));
                    return;
                }
                if (prog.name && !isSafeInput(prog.name)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, error: `اسم غير صالح: ${prog.name}` }));
                    return;
                }
            }

            // إعداد SSE
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
            });
            res.flushHeaders();

            function sendEvent(type, data) {
                res.write(`event: ${type}\n`);
                res.write(`data: ${JSON.stringify(data)}\n\n`);
            }

            let successCount = 0;
            let failCount = 0;
            let currentIndex = 0;

            function updateNext() {
                if (currentIndex >= programList.length) {
                    // انتهت جميع التحديثات
                    sendEvent('done', {
                        successCount,
                        failCount,
                        total: programList.length
                    });
                    res.end();
                    return;
                }

                const prog = programList[currentIndex];
                const total = programList.length;
                const idx = currentIndex;
                currentIndex++;

                sendEvent('start', { index: idx, total, name: prog.name, id: prog.id });
                console.log(`[API] Updating (${idx + 1}/${total}): ${prog.name || prog.id}`);

                // بناء الأمر بأمان (بدون interpolation مباشر — نمرر args كـ array)
                const args = ['upgrade'];
                if (prog.id) {
                    args.push('--id', prog.id.trim());
                } else {
                    args.push('--name', prog.name.trim());
                }
                args.push('--accept-source-agreements', '--accept-package-agreements');

                const child = spawn('winget', args, {
                    windowsHide: true,
                    encoding: 'utf8',
                });

                let outputLines = [];

                function handleLine(line) {
                    if (!line || !line.trim()) return;
                    outputLines.push(line.trim());
                    sendEvent('line', { index: idx, name: prog.name, text: line.trim() });
                }

                let stdoutBuf = '';
                child.stdout.on('data', (chunk) => {
                    stdoutBuf += chunk.toString('utf8');
                    const parts = stdoutBuf.split(/\r?\n/);
                    stdoutBuf = parts.pop();
                    parts.forEach(handleLine);
                });

                let stderrBuf = '';
                child.stderr.on('data', (chunk) => {
                    stderrBuf += chunk.toString('utf8');
                    const parts = stderrBuf.split(/\r?\n/);
                    stderrBuf = parts.pop();
                    parts.forEach(line => handleLine('[stderr] ' + line));
                });

                child.on('close', (code) => {
                    if (stdoutBuf.trim()) handleLine(stdoutBuf.trim());
                    if (stderrBuf.trim()) handleLine('[stderr] ' + stderrBuf.trim());

                    // winget يُعيد 0 عند النجاح
                    const succeeded = code === 0 || code === null;
                    if (succeeded) {
                        successCount++;
                        sendEvent('success', { index: idx, name: prog.name, id: prog.id });
                    } else {
                        failCount++;
                        sendEvent('fail', {
                            index: idx,
                            name: prog.name,
                            id: prog.id,
                            code,
                            output: outputLines.slice(-5).join('\n')
                        });
                    }

                    // تحديث البرنامج التالي
                    updateNext();
                });

                child.on('error', (err) => {
                    failCount++;
                    sendEvent('fail', {
                        index: idx,
                        name: prog.name,
                        id: prog.id,
                        error: err.message
                    });
                    updateNext();
                });
            }

            updateNext();
        });
        return;
    }

    // ===== Serve static files =====
    let filePath;
    if (pathname === '/' || pathname === '/index.html') {
        filePath = path.join(__dirname, 'index.html');
    } else {
        // منع path traversal
        const safePath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
        filePath = path.join(__dirname, safePath);
    }

    serveFile(res, filePath);
});

server.listen(PORT, '127.0.0.1', () => {
    console.log('');
    console.log('╔══════════════════════════════════════════╗');
    console.log('║     📦 مدير تحديثات البرامج  v2.0      ║');
    console.log('╠══════════════════════════════════════════╣');
    console.log(`║  🔗 http://localhost:${PORT}               ║`);
    console.log('║  🛡️  الأمان: مُحسَّن                    ║');
    console.log('║  📡 SSE: مُفعَّل                        ║');
    console.log('║  🚀 اضغط Ctrl+C للإيقاف                 ║');
    console.log('╚══════════════════════════════════════════╝');
    console.log('');
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.error(`❌ المنفذ ${PORT} مستخدم بالفعل! أغلق النسخة السابقة أولاً.`);
    } else {
        console.error('❌ خطأ في الخادم:', err.message);
    }
    process.exit(1);
});