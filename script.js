/**
 * مدير تحديثات البرامج — script.js v2.0
 * تحسينات: SSE، بحث/تصفية، modal تأكيد، إحصائيات، ترتيب
 */

const API_BASE = 'http://localhost:3777';

document.addEventListener('DOMContentLoaded', () => {

    // ========== DOM REFERENCES ==========
    const searchBtn           = document.getElementById('searchBtn');
    const statusMessage       = document.getElementById('statusMessage');
    const progressSection     = document.getElementById('progressSection');
    const progressBar         = document.getElementById('progressBar');
    const progressBarRole     = document.getElementById('progressBarRole');
    const progressText        = document.getElementById('progressText');
    const resultsSection      = document.getElementById('resultsSection');
    const tableBody           = document.getElementById('tableBody');
    const countBadge          = document.getElementById('countBadge');
    const filterInput         = document.getElementById('filterInput');
    const clearFilterBtn      = document.getElementById('clearFilterBtn');
    const filterEmpty         = document.getElementById('filterEmpty');
    const filterEmptyTerm     = document.getElementById('filterEmptyTerm');
    const selectAllCheckbox   = document.getElementById('selectAllCheckbox');
    const selectedCount       = document.getElementById('selectedCount');
    const selectedNum         = document.getElementById('selectedNum');
    const updateBtn           = document.getElementById('updateBtn');
    const updateBtnText       = document.getElementById('updateBtnText');
    const logSection          = document.getElementById('logSection');
    const logContainer        = document.getElementById('logContainer');
    const clearLogBtn         = document.getElementById('clearLogBtn');
    const toggleLogBtn        = document.getElementById('toggleLogBtn');
    const noResultsSection    = document.getElementById('noResultsSection');
    const statsBar            = document.getElementById('statsBar');
    const lastCheckTime       = document.getElementById('lastCheckTime');
    const totalUpdatedCount   = document.getElementById('totalUpdatedCount');
    const serverDot           = document.getElementById('serverDot');
    const serverStatusText    = document.getElementById('serverStatusText');
    const confirmModal        = document.getElementById('confirmModal');
    const modalBody           = document.getElementById('modalBody');
    const modalPrograms       = document.getElementById('modalPrograms');
    const modalCancel         = document.getElementById('modalCancel');
    const modalConfirm        = document.getElementById('modalConfirm');

    // ========== STATE ==========
    let updatesData   = [];
    let filteredData  = [];
    let isUpdating    = false;
    let isSearching   = false;
    let sortOrder     = { key: 'name', dir: 1 }; // 1=asc, -1=desc
    let logVisible    = true;
    let activeSSE     = null; // EventSource instance

    // ========== PERSISTENCE ==========
    function loadStats() {
        try {
            const last = localStorage.getItem('lastCheckTime');
            const total = parseInt(localStorage.getItem('totalUpdated') || '0', 10);
            if (last) lastCheckTime.textContent = formatTime(new Date(last));
            totalUpdatedCount.textContent = total;
        } catch {}
    }

    function saveLastCheck(date) {
        try {
            localStorage.setItem('lastCheckTime', date.toISOString());
            lastCheckTime.textContent = formatTime(date);
        } catch {}
    }

    function addToTotalUpdated(count) {
        try {
            const prev = parseInt(localStorage.getItem('totalUpdated') || '0', 10);
            const newVal = prev + count;
            localStorage.setItem('totalUpdated', newVal);
            totalUpdatedCount.textContent = newVal;
        } catch {}
    }

    // ========== FORMATTERS ==========
    function formatTime(date) {
        return date.toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
             + ' — '
             + date.toLocaleDateString('ar-SA', { day: '2-digit', month: '2-digit', year: 'numeric' });
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ========== STATUS ==========
    let statusTimer = null;
    function showStatus(message, type = 'info') {
        statusMessage.textContent = message;
        statusMessage.className = `status-message ${type}`;
        statusMessage.classList.remove('hidden');
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => statusMessage.classList.add('hidden'), 8000);
    }

    // ========== LOGGING ==========
    function log(message, type = 'progress') {
        const now = new Date();
        const ts = [now.getHours(), now.getMinutes(), now.getSeconds()]
            .map(n => String(n).padStart(2, '0')).join(':');
        const entry = document.createElement('div');
        entry.className = `log-entry log-${type}`;
        entry.innerHTML = `<span class="timestamp">[${ts}]</span> ${escapeHtml(message)}`;
        logContainer.appendChild(entry);
        logContainer.scrollTop = logContainer.scrollHeight;
        logSection.classList.remove('hidden');
    }

    function clearLog() {
        logContainer.innerHTML = '';
        logSection.classList.add('hidden');
        logVisible = true;
        updateLogToggleIcon();
    }

    function updateLogToggleIcon() {
        const icon = toggleLogBtn.querySelector('svg polyline');
        if (icon) {
            icon.setAttribute('points', logVisible ? '18 15 12 9 6 15' : '6 9 12 15 18 9');
        }
    }

    // ========== PROGRESS ==========
    function showProgress(show) {
        progressSection.classList.toggle('hidden', !show);
    }

    function setProgress(value, text) {
        const clamped = Math.min(100, Math.max(0, value));
        progressBar.style.width = `${clamped}%`;
        progressBarRole.setAttribute('aria-valuenow', clamped);
        if (text) progressText.textContent = text;
    }

    // ========== VISIBILITY HELPERS ==========
    function showResults(show) { resultsSection.classList.toggle('hidden', !show); }
    function showNoResults(show) { noResultsSection.classList.toggle('hidden', !show); }

    // ========== SERVER STATUS ==========
    async function checkServer() {
        try {
            const res = await fetch(`${API_BASE}/api/ping`, { signal: AbortSignal.timeout(3000) });
            const data = await res.json();
            return data.status === 'ok';
        } catch { return false; }
    }

    function setServerStatus(online) {
        serverDot.className = `status-dot ${online ? 'online' : 'offline'}`;
        serverStatusText.textContent = online ? 'الخادم متصل' : 'الخادم غير متصل';
        statsBar.classList.remove('hidden');
    }

    // ========== SEARCH FOR UPDATES ==========
    async function fetchUpdates() {
        if (isSearching) return;

        const serverOk = await checkServer();
        setServerStatus(serverOk);
        if (!serverOk) {
            showStatus('⚠️ الخادم غير متصل — شغّل: node server.js أولاً', 'error');
            log('❌ الخادم المحلي غير متصل. شغّل: node server.js', 'error');
            return;
        }

        isSearching = true;
        setSearching(true);
        showResults(false);
        showNoResults(false);
        showProgress(true);
        setProgress(10, 'جاري الاتصال بالخادم...');
        log('═══════ بدء البحث عن التحديثات ═══════', 'info');
        filterInput.value = '';
        clearFilterBtn.classList.add('hidden');

        try {
            setProgress(30, 'جاري تشغيل winget upgrade...');
            log('جاري استعلام winget...', 'progress');

            const response = await fetch(`${API_BASE}/api/check-updates`);
            const result = await response.json();

            if (!result.success) {
                throw new Error(result.error || 'فشل في الحصول على التحديثات');
            }

            setProgress(80, 'جاري تحليل النتائج...');
            log(`✅ تم استلام النتائج`, 'success');

            updatesData = result.programs || [];
            filteredData = updatesData.map((p, i) => ({ ...p, _origIndex: i }));

            setProgress(100, '✓ اكتمل البحث!');
            saveLastCheck(new Date());

            if (updatesData.length === 0) {
                showNoResults(true);
                log('✅ لا توجد برامج تحتاج إلى تحديث', 'success');
                showStatus('جميع البرامج محدثة!', 'success');
            } else {
                renderTable(filteredData);
                showResults(true);
                countBadge.textContent = updatesData.length;
                log(`📋 تم العثور على ${updatesData.length} برنامج`, 'success');
                updatesData.forEach((p, i) => {
                    log(`📦 ${i + 1}. ${p.name}${p.id ? ' ('+p.id+')' : ''}: ${p.currentVersion || '?'} → ${p.availableVersion}`, 'progress');
                });
                showStatus(`✓ تم العثور على ${updatesData.length} برنامج بحاجة للتحديث`, 'success');
            }

            resetSelectionUI();

        } catch (error) {
            showProgress(false);
            const msg = error.message || 'حدث خطأ غير متوقع';
            showStatus('✗ ' + msg, 'error');
            log(`❌ خطأ: ${msg}`, 'error');
        } finally {
            isSearching = false;
            setSearching(false);
            setTimeout(() => { setProgress(0); }, 800);
        }
    }

    function setSearching(on) {
        searchBtn.disabled = on;
        searchBtn.innerHTML = on
            ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10" stroke-dasharray="31.4 31.4" class="spin"/></svg><span>جاري البحث...</span>`
            : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><span>البحث عن التحديثات</span>`;
    }

    // ========== RENDER TABLE ==========
    function renderTable(data) {
        tableBody.innerHTML = '';

        if (data.length === 0) {
            filterEmpty.classList.remove('hidden');
            filterEmptyTerm.textContent = filterInput.value;
            return;
        }
        filterEmpty.classList.add('hidden');

        data.forEach((program, index) => {
            const row = document.createElement('tr');
            row.dataset.index = program._origIndex;

            const nameDisplay = `<span class="program-name">${escapeHtml(program.name)}${program.id ? `<small>${escapeHtml(program.id)}</small>` : ''}</span>`;

            row.innerHTML = `
                <td>${index + 1}</td>
                <td>${nameDisplay}</td>
                <td><span class="version-text old-version">${escapeHtml(program.currentVersion || '—')}</span></td>
                <td><span class="version-text new-version">${escapeHtml(program.availableVersion || '—')}</span></td>
                <td><span class="source-badge">${escapeHtml(program.source || 'winget')}</span></td>
                <td>
                    <label class="checkbox-label" aria-label="تحديد ${escapeHtml(program.name)}">
                        <input type="checkbox" class="program-checkbox" data-index="${program._origIndex}" id="cb-${program._origIndex}">
                        <span class="checkmark"></span>
                    </label>
                </td>
            `;

            tableBody.appendChild(row);
        });

        document.querySelectorAll('.program-checkbox').forEach(cb => {
            cb.addEventListener('change', handleCheckboxChange);
        });
    }

    // ========== FILTER ==========
    function applyFilter() {
        const term = filterInput.value.trim().toLowerCase();
        clearFilterBtn.classList.toggle('hidden', !term);

        if (!term) {
            filteredData = updatesData.map((p, i) => ({ ...p, _origIndex: i }));
        } else {
            filteredData = updatesData
                .map((p, i) => ({ ...p, _origIndex: i }))
                .filter(p =>
                    p.name.toLowerCase().includes(term) ||
                    (p.id && p.id.toLowerCase().includes(term)) ||
                    (p.source && p.source.toLowerCase().includes(term))
                );
        }

        applySortToFiltered();
        renderTable(filteredData);
        updateSelectionAfterFilter();
    }

    // ========== SORT ==========
    function applySortToFiltered() {
        filteredData.sort((a, b) => {
            const av = (a[sortOrder.key] || '').toLowerCase();
            const bv = (b[sortOrder.key] || '').toLowerCase();
            return av.localeCompare(bv, 'ar') * sortOrder.dir;
        });
    }

    document.querySelectorAll('.sort-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const key = btn.dataset.sort;
            if (sortOrder.key === key) {
                sortOrder.dir *= -1;
            } else {
                sortOrder.key = key;
                sortOrder.dir = 1;
            }
            // Update sort icon
            document.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('sorted-asc', 'sorted-desc'));
            btn.classList.add(sortOrder.dir === 1 ? 'sorted-asc' : 'sorted-desc');
            applySortToFiltered();
            renderTable(filteredData);
            updateSelectionAfterFilter();
        });
    });

    // ========== CHECKBOX MANAGEMENT ==========
    function handleCheckboxChange() {
        updateSelectionUI();
    }

    function updateSelectionUI() {
        const all = document.querySelectorAll('.program-checkbox');
        const checked = document.querySelectorAll('.program-checkbox:checked');
        const count = checked.length;

        selectAllCheckbox.checked = count === all.length && all.length > 0;
        selectAllCheckbox.indeterminate = count > 0 && count < all.length;

        updateBtn.disabled = count === 0 || isUpdating;
        updateBtnText.textContent = count > 0 ? `تحديث (${count}) برنامج` : 'تحديث البرامج المحددة';

        selectedCount.classList.toggle('hidden', count === 0);
        selectedNum.textContent = count;
    }

    function updateSelectionAfterFilter() {
        resetSelectionUI();
    }

    function resetSelectionUI() {
        selectAllCheckbox.checked = false;
        selectAllCheckbox.indeterminate = false;
        updateBtn.disabled = true;
        updateBtnText.textContent = 'تحديث البرامج المحددة';
        selectedCount.classList.add('hidden');
    }

    selectAllCheckbox.addEventListener('change', () => {
        document.querySelectorAll('.program-checkbox').forEach(cb => {
            cb.checked = selectAllCheckbox.checked;
        });
        updateSelectionUI();
    });

    // ========== CONFIRM MODAL ==========
    function showConfirmModal(programs, onConfirm) {
        modalBody.textContent = `سيتم تحديث ${programs.length} برنامج. هل أنت متأكد؟`;

        modalPrograms.innerHTML = programs
            .map(p => `<div class="modal-program-item">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                <span>${escapeHtml(p.name)}</span>
                <span class="modal-version">${escapeHtml(p.currentVersion || '?')} → ${escapeHtml(p.availableVersion)}</span>
            </div>`)
            .join('');

        confirmModal.classList.remove('hidden');
        confirmModal.classList.add('show');
        modalConfirm.focus();

        function cleanup() {
            confirmModal.classList.remove('show');
            confirmModal.classList.add('hidden');
            modalConfirm.removeEventListener('click', handleConfirm);
            modalCancel.removeEventListener('click', handleCancel);
            confirmModal.removeEventListener('click', handleBackdrop);
            document.removeEventListener('keydown', handleEsc);
        }

        function handleConfirm() { cleanup(); onConfirm(); }
        function handleCancel() { cleanup(); }
        function handleBackdrop(e) { if (e.target === confirmModal) cleanup(); }
        function handleEsc(e) { if (e.key === 'Escape') cleanup(); }

        modalConfirm.addEventListener('click', handleConfirm);
        modalCancel.addEventListener('click', handleCancel);
        confirmModal.addEventListener('click', handleBackdrop);
        document.addEventListener('keydown', handleEsc);
    }

    // ========== UPDATE VIA SSE ==========
    function updateSelected() {
        if (isUpdating) return;

        const checkedBoxes = document.querySelectorAll('.program-checkbox:checked');
        if (checkedBoxes.length === 0) return;

        const selectedPrograms = Array.from(checkedBoxes).map(cb => {
            const idx = parseInt(cb.dataset.index, 10);
            return updatesData[idx];
        }).filter(Boolean);

        showConfirmModal(selectedPrograms, () => {
            startUpdate(selectedPrograms);
        });
    }

    function startUpdate(selectedPrograms) {
        isUpdating = true;
        updateBtn.disabled = true;
        updateBtn.classList.add('updating');
        searchBtn.disabled = true;

        document.querySelectorAll('.program-checkbox').forEach(cb => cb.disabled = true);
        selectAllCheckbox.disabled = true;

        log('═══════ بدء عملية التحديث ═══════', 'info');
        log(`🔄 سيتم تحديث ${selectedPrograms.length} برنامج...`, 'info');
        showProgress(true);
        setProgress(0, 'جاري التحضير...');

        let successCount = 0;
        let failCount = 0;
        const total = selectedPrograms.length;

        // إرسال الطلب وفتح SSE stream
        fetch(`${API_BASE}/api/update-stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ programs: selectedPrograms })
        }).then(response => {
            if (!response.ok) {
                return response.json().then(err => { throw new Error(err.error || 'خطأ في الخادم'); });
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';

            function parseSSE(chunk) {
                buffer += chunk;
                const parts = buffer.split('\n\n');
                buffer = parts.pop(); // ما لم يُكتمل بعد

                for (const part of parts) {
                    let eventType = 'message';
                    let dataStr = '';
                    for (const line of part.split('\n')) {
                        if (line.startsWith('event: ')) eventType = line.slice(7).trim();
                        if (line.startsWith('data: ')) dataStr = line.slice(6).trim();
                    }
                    if (!dataStr) continue;
                    try {
                        const data = JSON.parse(dataStr);
                        handleSSEEvent(eventType, data);
                    } catch {}
                }
            }

            function handleSSEEvent(type, data) {
                switch (type) {
                    case 'start':
                        log(`⬇️ جاري تحديث: ${data.name}... (${data.index + 1}/${data.total})`, 'progress');
                        setProgress(((data.index) / total) * 90, `جاري تحديث: ${data.name} (${data.index + 1}/${data.total})`);
                        updateBtnText.textContent = `جاري التحديث... (${data.index + 1}/${total})`;
                        break;

                    case 'line':
                        // عرض خرج winget الخام في السجل فقط إذا كان مهماً
                        if (data.text && !data.text.match(/^\s*$|^-{3,}|^={3,}/)) {
                            log(`  ${data.text}`, 'progress');
                        }
                        break;

                    case 'success':
                        successCount++;
                        log(`✅ تم تحديث: ${data.name}`, 'success');
                        markRowUpdated(data.index, true);
                        break;

                    case 'fail':
                        failCount++;
                        log(`❌ فشل تحديث: ${data.name}${data.error ? ' — ' + data.error : ''}`, 'error');
                        markRowUpdated(data.index, false);
                        break;

                    case 'done':
                        setProgress(100, '✓ اكتملت عملية التحديث!');
                        const summary = buildSummary(data.successCount, data.failCount);
                        const sType = data.failCount === 0 ? 'success' : (data.successCount > 0 ? 'info' : 'error');
                        showStatus(summary, sType);
                        log('─────────────────────────────────', 'info');
                        log(summary, sType);
                        log('═══════ انتهت عملية التحديث ═══════', 'info');
                        addToTotalUpdated(data.successCount);
                        finishUpdate();
                        break;
                }
            }

            function pump() {
                return reader.read().then(({ done, value }) => {
                    if (done) {
                        // تأكد من معالجة ما تبقى
                        if (buffer.trim()) parseSSE('');
                        if (!isUpdating) return;
                        // إذا انتهت القراءة بدون حدث done — نُنهي يدوياً
                        const summary = buildSummary(successCount, failCount);
                        showStatus(summary, failCount === 0 ? 'success' : 'info');
                        finishUpdate();
                        return;
                    }
                    parseSSE(decoder.decode(value, { stream: true }));
                    return pump();
                });
            }

            pump().catch(err => {
                log(`❌ خطأ في الاتصال: ${err.message}`, 'error');
                finishUpdate();
            });

        }).catch(err => {
            log(`❌ خطأ: ${err.message}`, 'error');
            showStatus('❌ ' + err.message, 'error');
            finishUpdate();
        });
    }

    function buildSummary(success, fail) {
        let s = '';
        if (success > 0) s += `✅ تم تحديث ${success} برنامج بنجاح. `;
        if (fail > 0) s += `❌ فشل تحديث ${fail} برنامج.`;
        return s || '⚠️ لم يتم تحديث أي برنامج';
    }

    function markRowUpdated(origIndex, success) {
        const row = tableBody.querySelector(`tr[data-index="${origIndex}"]`);
        if (!row) return;
        row.style.opacity = '0.65';
        row.style.background = success
            ? 'rgba(0, 212, 170, 0.07)'
            : 'rgba(255, 107, 107, 0.07)';
        const cb = row.querySelector('.program-checkbox');
        if (cb) { cb.checked = false; cb.disabled = true; }
        const checkmark = row.querySelector('.checkmark');
        if (checkmark) {
            checkmark.style.borderColor = success ? '#00d4aa' : '#ff6b6b';
            checkmark.style.background = success ? 'rgba(0,212,170,0.15)' : 'rgba(255,107,107,0.15)';
        }
    }

    function finishUpdate() {
        isUpdating = false;
        updateBtn.classList.remove('updating');
        updateBtn.disabled = true;
        updateBtnText.textContent = 'تحديث البرامج المحددة';
        searchBtn.disabled = false;

        document.querySelectorAll('.program-checkbox:not(:disabled)').forEach(cb => cb.disabled = false);
        selectAllCheckbox.disabled = false;
        selectAllCheckbox.checked = false;
        selectAllCheckbox.indeterminate = false;
        selectedCount.classList.add('hidden');

        setTimeout(() => { showProgress(false); setProgress(0); }, 3000);
    }

    // ========== FILTER EVENTS ==========
    filterInput.addEventListener('input', applyFilter);
    clearFilterBtn.addEventListener('click', () => {
        filterInput.value = '';
        applyFilter();
        filterInput.focus();
    });

    // ========== LOG TOGGLE ==========
    toggleLogBtn.addEventListener('click', () => {
        logVisible = !logVisible;
        logContainer.style.display = logVisible ? '' : 'none';
        updateLogToggleIcon();
    });

    // ========== EVENT LISTENERS ==========
    searchBtn.addEventListener('click', fetchUpdates);
    updateBtn.addEventListener('click', updateSelected);
    clearLogBtn.addEventListener('click', clearLog);

    // ========== KEYBOARD SHORTCUTS ==========
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.key === 'Enter' && !updateBtn.disabled) {
            e.preventDefault();
            updateSelected();
        }
        if (e.ctrlKey && e.key === 'f' && !isSearching) {
            e.preventDefault();
            if (filterInput && resultsSection && !resultsSection.classList.contains('hidden')) {
                filterInput.focus();
            } else {
                fetchUpdates();
            }
        }
        if (e.ctrlKey && e.key === 'r' && !isSearching) {
            e.preventDefault();
            fetchUpdates();
        }
    });

    // ========== INIT ==========
    loadStats();

    log('📋 مدير تحديثات البرامج v2.0 جاهز', 'info');
    log('💡 اختصارات: Ctrl+R للبحث، Ctrl+F للتصفية، Ctrl+Enter للتحديث', 'info');

    checkServer().then(ok => {
        setServerStatus(ok);
        if (ok) {
            log('✅ الخادم متصل وجاهز (v2.0)', 'success');
        } else {
            log('⚠️ الخادم غير متصل — شغّل: node server.js', 'warning');
        }
    });

    // فحص دوري لحالة الخادم كل 30 ثانية
    setInterval(async () => {
        if (!isSearching && !isUpdating) {
            const ok = await checkServer();
            setServerStatus(ok);
        }
    }, 30000);
});