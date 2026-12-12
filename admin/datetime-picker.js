import { validGardenDate } from '../src/garden-content.js';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const pad2 = value => String(Math.max(0, Math.floor(Number(value) || 0))).padStart(2, '0');
const pad4 = value => String(Math.max(0, Math.floor(Number(value) || 0))).padStart(4, '0');

export function localOffsetString(date = new Date()) {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function nowLocalIso({ includeTime = true, includeSeconds = true, includeOffset = true, now = new Date() } = {}) {
  const base = `${pad4(now.getFullYear())}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  if (!includeTime) return base;
  const time = includeSeconds ? `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}` : `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  return `${base}T${time}${includeOffset ? localOffsetString(now) : ''}`;
}

export function timeZoneKind(value) {
  if (typeof value !== 'string' || !value) return '';
  if (/(?:Z|[+-]\d\d:?\d\d)$/.test(value)) return 'offset';
  return value.includes('T') ? 'unspecified' : '';
}

export function parseGardenDateParts(value, { convertUtcToLocal = false } = {}) {
  if (typeof value !== 'string' || !value.trim() || !validGardenDate(value.trim())) return null;
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!match) return null;
  const hasTime = match[4] !== undefined;
  let year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  let hour = hasTime ? Number(match[4]) : 0, minute = hasTime ? Number(match[5]) : 0, second = match[6] !== undefined ? Number(match[6]) : 0;
  let offset = match[8] || '';
  if (offset && offset !== 'Z' && !offset.includes(':')) offset = `${offset.slice(0, 3)}:${offset.slice(3)}`;
  if (convertUtcToLocal && hasTime && offset === 'Z') {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.valueOf())) {
      year = parsed.getFullYear(); month = parsed.getMonth() + 1; day = parsed.getDate();
      hour = parsed.getHours(); minute = parsed.getMinutes(); second = parsed.getSeconds();
      offset = localOffsetString(parsed);
    }
  }
  return { year, month, day, hasTime, hour, minute, second, offset, raw: trimmed };
}

export function formatGardenDateParts(parts) {
  if (!parts || !Number.isFinite(parts.year) || !Number.isFinite(parts.month) || !Number.isFinite(parts.day)) return null;
  const datePart = `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}`;
  if (!parts.hasTime) return datePart;
  const hour = Math.max(0, Math.min(23, Math.floor(Number(parts.hour) || 0)));
  const minute = Math.max(0, Math.min(59, Math.floor(Number(parts.minute) || 0)));
  const second = Math.max(0, Math.min(59, Math.floor(Number(parts.second) || 0)));
  const offset = typeof parts.offset === 'string' && /^(?:Z|[+-]\d{2}:\d{2})$/.test(parts.offset) ? parts.offset : '';
  return `${datePart}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${offset}`;
}

export function formatDisplayDate(value, { empty = '未设置时间', showSeconds = false, convertUtcToLocal = false, showOffset = true } = {}) {
  if (!value) return empty;
  const parts = parseGardenDateParts(value, { convertUtcToLocal });
  if (!parts) return String(value);
  const dateStr = `${pad4(parts.year)}.${pad2(parts.month)}.${pad2(parts.day)}`;
  if (!parts.hasTime) return dateStr;
  const timeStr = showSeconds ? `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}` : `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  const localOffset = localOffsetString();
  const offsetNote = showOffset && parts.offset && parts.offset !== localOffset ? ` (${parts.offset === 'Z' ? 'UTC' : parts.offset})` : '';
  return `${dateStr} ${timeStr}${offsetNote}`;
}

export function buildCalendarMonth(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const leading = (first.getUTCDay() + 6) % 7; // Monday = 0 ... Sunday = 6
  const start = new Date(Date.UTC(year, month - 1, 1 - leading));
  const cells = [];
  for (let index = 0; index < 42; index++) {
    const cellDate = new Date(start.getTime() + index * 86400000);
    const y = cellDate.getUTCFullYear(), m = cellDate.getUTCMonth() + 1, d = cellDate.getUTCDate();
    cells.push({ year: y, month: m, day: d, inMonth: y === year && m === month, iso: `${pad4(y)}-${pad2(m)}-${pad2(d)}` });
  }
  return cells;
}

const CALENDAR_SVG = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.35"/><path d="M5 1.75V4M11 1.75V4M2 6.5H14" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><circle cx="5.5" cy="9.5" r=".9" fill="currentColor"/><circle cx="8" cy="9.5" r=".9" fill="currentColor"/><circle cx="10.5" cy="9.5" r=".9" fill="currentColor"/></svg>';

let activeClose = null;
export function closeActiveDateTimePicker() {
  activeClose?.();
}

export function createDateTimeField(label, value, onChange, {
  placeholder = '选择日期与时间…',
  help = '',
  convertUtcToLocal = false,
  defaultOffset = '',
  referenceDate = null,
  referenceLabel = '采用文件修改时间',
  clearable = true,
  className = '',
} = {}) {
  let currentValue = typeof value === 'string' && value.trim() ? value.trim() : null;
  let open = false;
  let popover = null;
  let cleanupListeners = null;

  const today = () => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(), hour: now.getHours(), minute: now.getMinutes(), second: now.getSeconds(), iso: `${pad4(now.getFullYear())}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}` };
  };

  const initialParts = () => parseGardenDateParts(currentValue, { convertUtcToLocal });
  let viewYear = initialParts()?.year || today().year;
  let viewMonth = initialParts()?.month || today().month;

  const wrapper = document.createElement('div');
  wrapper.className = `field datetime-field${className ? ` ${className}` : ''}`;

  const titleEl = document.createElement('span');
  titleEl.className = 'field-label';
  titleEl.textContent = label;

  const control = document.createElement('div');
  control.className = 'datetime-control';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'datetime-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', label);

  const icon = document.createElement('span');
  icon.className = 'datetime-icon';
  icon.innerHTML = CALENDAR_SVG;

  const valueSpan = document.createElement('span');
  valueSpan.className = 'datetime-value';

  trigger.append(icon, valueSpan);

  const clearButton = document.createElement('button');
  clearButton.type = 'button';
  clearButton.className = 'datetime-clear';
  clearButton.textContent = '×';
  clearButton.setAttribute('aria-label', `清空${label}`);
  clearButton.title = `清空${label}`;

  control.append(trigger);
  if (clearable) control.append(clearButton);
  wrapper.append(titleEl, control);
  if (help) {
    const helpEl = document.createElement('span');
    helpEl.className = 'help';
    helpEl.textContent = help;
    wrapper.append(helpEl);
  }

  function syncTrigger() {
    const hasValue = Boolean(currentValue);
    valueSpan.textContent = hasValue ? formatDisplayDate(currentValue, { convertUtcToLocal, showSeconds: false }) : placeholder;
    trigger.classList.toggle('is-empty', !hasValue);
    trigger.classList.toggle('is-invalid', hasValue && !validGardenDate(currentValue));
    clearButton.hidden = !clearable || !hasValue;
  }

  function commit(next) {
    const normalized = typeof next === 'string' && next.trim() ? next.trim() : null;
    if (normalized === currentValue) return;
    currentValue = normalized;
    syncTrigger();
    onChange(currentValue);
  }

  function positionPopover() {
    if (!popover || !open) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const popRect = popover.getBoundingClientRect();
    const width = popRect.width || 308;
    const height = popRect.height || 360;
    const margin = 10;
    let left = rect.left;
    if (left + width > vw - margin) left = Math.max(margin, vw - width - margin);
    let top = rect.bottom + 6;
    if (top + height > vh - margin && rect.top - height - 6 >= margin) top = rect.top - height - 6;
    else if (top + height > vh - margin) top = Math.max(margin, vh - height - margin);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function close({ focusTrigger = false } = {}) {
    if (!open) return;
    open = false;
    trigger.setAttribute('aria-expanded', 'false');
    cleanupListeners?.();
    cleanupListeners = null;
    if (popover) {
      try { if (typeof popover.hidePopover === 'function' && popover.matches(':popover-open')) popover.hidePopover(); } catch { /* ignore */ }
      popover.remove();
      popover = null;
    }
    if (activeClose === close) activeClose = null;
    if (focusTrigger) trigger.focus({ preventScroll: true });
  }

  function renderPopoverContent() {
    if (!popover) return;
    const parts = initialParts();
    const now = today();
    const selectedIso = parts ? `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}` : '';
    const hasTime = parts ? parts.hasTime : true;
    const hourVal = parts?.hasTime ? parts.hour : now.hour;
    const minuteVal = parts?.hasTime ? parts.minute : now.minute;
    const secondVal = parts?.hasTime ? parts.second : 0;
    const activeOffset = parts?.offset ?? defaultOffset;

    popover.replaceChildren();

    // Header: prev month, year select, month select, next month
    const header = document.createElement('div');
    header.className = 'dtp-header';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button'; prevBtn.className = 'dtp-nav'; prevBtn.textContent = '‹'; prevBtn.setAttribute('aria-label', '上一个月');
    prevBtn.addEventListener('click', () => {
      viewMonth--;
      if (viewMonth < 1) { viewMonth = 12; viewYear--; }
      renderPopoverContent();
    });

    const yearSelect = document.createElement('select');
    yearSelect.className = 'dtp-select'; yearSelect.setAttribute('aria-label', '选择年份');
    const minYear = Math.min(2015, viewYear - 5, now.year - 10);
    const maxYear = Math.max(now.year + 5, viewYear + 5);
    for (let y = maxYear; y >= minYear; y--) {
      const opt = document.createElement('option'); opt.value = String(y); opt.textContent = `${y} 年`;
      if (y === viewYear) opt.selected = true;
      yearSelect.append(opt);
    }
    yearSelect.addEventListener('change', () => { viewYear = Number(yearSelect.value); renderPopoverContent(); });

    const monthSelect = document.createElement('select');
    monthSelect.className = 'dtp-select'; monthSelect.setAttribute('aria-label', '选择月份');
    for (let m = 1; m <= 12; m++) {
      const opt = document.createElement('option'); opt.value = String(m); opt.textContent = `${m} 月`;
      if (m === viewMonth) opt.selected = true;
      monthSelect.append(opt);
    }
    monthSelect.addEventListener('change', () => { viewMonth = Number(monthSelect.value); renderPopoverContent(); });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button'; nextBtn.className = 'dtp-nav'; nextBtn.textContent = '›'; nextBtn.setAttribute('aria-label', '下一个月');
    nextBtn.addEventListener('click', () => {
      viewMonth++;
      if (viewMonth > 12) { viewMonth = 1; viewYear++; }
      renderPopoverContent();
    });

    header.append(prevBtn, yearSelect, monthSelect, nextBtn);

    // Weekday row
    const weekdays = document.createElement('div');
    weekdays.className = 'dtp-weekdays';
    for (const dayName of WEEKDAYS) {
      const span = document.createElement('span'); span.textContent = dayName; weekdays.append(span);
    }

    // Calendar grid
    const grid = document.createElement('div');
    grid.className = 'dtp-grid';
    for (const cell of buildCalendarMonth(viewYear, viewMonth)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dtp-day';
      if (!cell.inMonth) btn.classList.add('is-outside');
      if (cell.iso === now.iso) btn.classList.add('is-today');
      if (cell.iso === selectedIso) btn.classList.add('is-selected');
      btn.textContent = String(cell.day);
      btn.setAttribute('data-date', cell.iso);
      btn.setAttribute('aria-label', `${cell.year}年${cell.month}月${cell.day}日`);
      btn.setAttribute('aria-pressed', String(cell.iso === selectedIso));
      btn.addEventListener('click', () => {
        viewYear = cell.year; viewMonth = cell.month;
        const next = formatGardenDateParts({
          year: cell.year, month: cell.month, day: cell.day,
          hasTime, hour: hourVal, minute: minuteVal, second: secondVal, offset: activeOffset,
        });
        commit(next);
        renderPopoverContent();
      });
      grid.append(btn);
    }

    // Time section
    const timeSection = document.createElement('div');
    timeSection.className = 'dtp-time';

    const timeToggleLabel = document.createElement('label');
    timeToggleLabel.className = 'dtp-time-toggle';
    const timeCheckbox = document.createElement('input');
    timeCheckbox.type = 'checkbox';
    timeCheckbox.checked = hasTime;
    timeCheckbox.addEventListener('change', () => {
      const base = initialParts() || { year: viewYear, month: viewMonth, day: now.day, hour: now.hour, minute: now.minute, second: 0, offset: defaultOffset };
      const next = formatGardenDateParts({
        year: base.year, month: base.month, day: base.day,
        hasTime: timeCheckbox.checked, hour: base.hasTime ? base.hour : now.hour, minute: base.hasTime ? base.minute : now.minute, second: base.hasTime ? base.second : 0,
        offset: base.offset || defaultOffset,
      });
      commit(next);
      renderPopoverContent();
    });
    timeToggleLabel.append(timeCheckbox, document.createTextNode('包含具体时间'));
    timeSection.append(timeToggleLabel);

    if (hasTime) {
      const pickers = document.createElement('div');
      pickers.className = 'dtp-time-inputs';
      const numSelect = (max, current, ariaLabel, unit) => {
        const select = document.createElement('select');
        select.className = 'dtp-time-select';
        select.setAttribute('aria-label', ariaLabel);
        for (let i = 0; i <= max; i++) {
          const opt = document.createElement('option');
          opt.value = String(i); opt.textContent = `${pad2(i)}${unit}`;
          if (i === current) opt.selected = true;
          select.append(opt);
        }
        return select;
      };
      const hSel = numSelect(23, hourVal, '小时', '');
      const mSel = numSelect(59, minuteVal, '分钟', '');
      const sSel = numSelect(59, secondVal, '秒', '');
      const updateTime = () => {
        const base = initialParts() || { year: viewYear, month: viewMonth, day: now.day, offset: defaultOffset };
        commit(formatGardenDateParts({
          year: base.year, month: base.month, day: base.day, hasTime: true,
          hour: Number(hSel.value), minute: Number(mSel.value), second: Number(sSel.value),
          offset: base.offset || defaultOffset,
        }));
      };
      hSel.addEventListener('change', updateTime);
      mSel.addEventListener('change', updateTime);
      sSel.addEventListener('change', updateTime);
      const colon1 = document.createElement('span'); colon1.textContent = ':';
      const colon2 = document.createElement('span'); colon2.textContent = ':';
      pickers.append(hSel, colon1, mSel, colon2, sSel);
      if (activeOffset) {
        const tz = document.createElement('span');
        tz.className = 'dtp-tz';
        tz.textContent = activeOffset === 'Z' ? 'UTC' : activeOffset;
        tz.title = '保留该时间的时区标记';
        pickers.append(tz);
      }
      timeSection.append(pickers);
    }

    // Reference date shortcut (e.g. fileModifiedAt for undated photos)
    let refRow = null;
    if (referenceDate) {
      const refParts = parseGardenDateParts(referenceDate, { convertUtcToLocal: true });
      if (refParts) {
        refRow = document.createElement('div');
        refRow.className = 'dtp-reference';
        const refBtn = document.createElement('button');
        refBtn.type = 'button';
        refBtn.className = 'button secondary small';
        refBtn.textContent = `${referenceLabel}（${formatDisplayDate(referenceDate, { convertUtcToLocal: true, showOffset: false })}）`;
        refBtn.addEventListener('click', () => {
          const next = formatGardenDateParts({ ...refParts, offset: defaultOffset });
          viewYear = refParts.year; viewMonth = refParts.month;
          commit(next);
          renderPopoverContent();
        });
        refRow.append(refBtn);
      }
    }

    // Footer actions
    const footer = document.createElement('div');
    footer.className = 'dtp-footer';

    const nowBtn = document.createElement('button');
    nowBtn.type = 'button'; nowBtn.className = 'button secondary small'; nowBtn.textContent = hasTime ? '此刻' : '今天';
    nowBtn.addEventListener('click', () => {
      const currentNow = today();
      viewYear = currentNow.year; viewMonth = currentNow.month;
      const next = formatGardenDateParts({
        year: currentNow.year, month: currentNow.month, day: currentNow.day,
        hasTime, hour: currentNow.hour, minute: currentNow.minute, second: currentNow.second,
        offset: defaultOffset,
      });
      commit(next);
      renderPopoverContent();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button'; clearBtn.className = 'button secondary small'; clearBtn.textContent = '清空';
    clearBtn.hidden = !clearable;
    clearBtn.addEventListener('click', () => {
      commit(null);
      close({ focusTrigger: true });
    });

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button'; doneBtn.className = 'button primary small'; doneBtn.textContent = '完成';
    doneBtn.addEventListener('click', () => close({ focusTrigger: true }));

    footer.append(nowBtn, clearBtn, doneBtn);
    popover.append(header, weekdays, grid, timeSection, ...(refRow ? [refRow] : []), footer);
    if (open) positionPopover();
  }

  function openPopover() {
    if (open) { close({ focusTrigger: true }); return; }
    closeActiveDateTimePicker();
    const parts = initialParts();
    const now = today();
    viewYear = parts?.year || now.year;
    viewMonth = parts?.month || now.month;

    popover = document.createElement('div');
    popover.className = 'datetime-popover';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', `${label}日历选择`);

    const supportsPopover = typeof popover.showPopover === 'function';
    const hostDialog = trigger.closest?.('dialog');
    if (supportsPopover) {
      popover.setAttribute('popover', 'manual');
      (hostDialog || document.body).append(popover);
    } else {
      (hostDialog || document.body).append(popover);
    }

    open = true;
    activeClose = close;
    trigger.setAttribute('aria-expanded', 'true');
    renderPopoverContent();
    if (supportsPopover) {
      try { popover.showPopover(); } catch { /* fallback to fixed overlay */ }
    }
    positionPopover();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => positionPopover());

    const onPointerDown = event => {
      if (!popover || popover.contains(event.target) || control.contains(event.target)) return;
      close();
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close({ focusTrigger: true });
      }
    };
    const onReflow = () => positionPopover();

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    cleanupListeners = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }

  trigger.addEventListener('click', openPopover);
  clearButton.addEventListener('click', event => {
    event.stopPropagation();
    commit(null);
    close();
  });

  syncTrigger();
  wrapper.setValue = next => {
    currentValue = typeof next === 'string' && next.trim() ? next.trim() : null;
    syncTrigger();
  };
  return wrapper;
}
