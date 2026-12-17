/*!
 * wirepicker - framework-agnostic date and date-range picker
 *
 * Markup comes from the <x-wirepicker> Blade component: a [data-wirepicker] root with hidden
 * inputs ([data-wp-input="start"], and "end" for a range) holding Y-m-d values, or
 * "Y-m-d H:i" with the `time` option (data-wp-time), a trigger
 * button and an optional clear button. This file draws the calendar in one popover on
 * <body>, so no table, card or modal around the picker can clip it.
 *
 * Writing a value sets the hidden inputs and fires `input` and `change` on them, which is all
 * wire:model and plain forms need; the root also fires `wirepicker:change` with
 * { value, start, end } for Alpine or vanilla listeners.
 *
 * Values written from outside (a Livewire property reset, a form reset) are picked up after
 * every Livewire request, or by calling Wirepicker.refresh().
 *
 * `<x-wiretimepicker>` uses the same root with data-wp-mode="time": one input holding "H:i",
 * and a list of times in the popover instead of a calendar.
 *
 * With data-wp-precision ("minute" or "second", from `any-minute` / `any-second`) the time is
 * picked unit by unit instead of from a list every `step` minutes: columns of hours, minutes
 * and seconds in a time picker, one select per unit under a calendar. "second" writes "H:i:s".
 *
 * Languages come from Intl: months, weekdays, the date format and the first day of the week
 * all follow data-wp-locale, with no locale files.
 */
(function () {
    'use strict';

    if (window.Wirepicker) {
        return;
    }

    /* ---------------------------------------------------------------
       Dates: plain local dates, always Y-m-d strings out; with the
       `time` option a separate "H:i" rides along ("Y-m-d H:i")
       --------------------------------------------------------------- */

    const pad = (n) => String(n).padStart(2, '0');

    const toIso = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

    function parse(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');

        if (!match) {
            return null;
        }

        const date = new Date(+match[1], +match[2] - 1, +match[3]);

        return date.getMonth() === +match[2] - 1 ? date : null;
    }

    /** "Y-m-d", "Y-m-d H:i" or "Y-m-d H:i:s" into { date, time }: time is "HH:MM[:SS]" or null. */
    function parseValue(value) {
        const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value || '');

        if (!match || !parse(match[1])) {
            return { date: null, time: null };
        }

        const valid = match[2] !== undefined && +match[2] < 24 && +match[3] < 60 && (match[4] === undefined || +match[4] < 60);

        return { date: parse(match[1]), time: valid ? `${match[2]}:${match[3]}${match[4] !== undefined ? `:${match[4]}` : ''}` : null };
    }

    /** The times offered in a day, every `step` minutes: "00:00", "00:15" … */
    function times(step) {
        const every = step > 0 && step <= 720 ? step : 15;

        return Array.from({ length: Math.ceil(1440 / every) }, (_, i) => `${pad(Math.floor((i * every) / 60))}:${pad((i * every) % 60)}`);
    }

    /** "H:i" or "H:i:s" when it is a real time of day, else null. */
    const parseTime = (value) => (/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value || '') ? value : null);

    /** "H:i[:s]" into { h, m, s } numbers; what is missing is null. */
    function timeParts(time) {
        const [h, m, s] = (time || '').split(':');
        const number = (part) => (part === undefined || part === '' ? null : +part);

        return { h: number(h), m: number(m), s: number(s) };
    }

    /** The parts back into "H:i", or "H:i:s" to the second; a part not chosen yet counts as 0. */
    function joinTime(parts, precision) {
        const base = `${pad(parts.h ?? 0)}:${pad(parts.m ?? 0)}`;

        return precision === 'second' ? `${base}:${pad(parts.s ?? 0)}` : base;
    }

    const secondsOf = (parts) => ((parts.h ?? 0) * 60 + (parts.m ?? 0)) * 60 + (parts.s ?? 0);

    /**
     * Whether a unit's value can be picked, with the other units as they are, between min and
     * max ("H:i"). An hour fits if any of its minutes does; a minute if any of its seconds does.
     */
    function clockAllows(unit, value, parts, min, max) {
        const low = min ? secondsOf(timeParts(min)) : 0;
        const high = max ? secondsOf(timeParts(max)) : 86399;
        const from = unit === 'h' ? value * 3600
            : unit === 'm' ? ((parts.h ?? 0) * 60 + value) * 60
            : ((parts.h ?? 0) * 60 + (parts.m ?? 0)) * 60 + value;
        const to = from + (unit === 'h' ? 3599 : unit === 'm' ? 59 : 0);

        return to >= low && from <= high;
    }

    /** The parts moved inside min and max ("H:i"): a time past either end becomes that end. */
    function clampTime(parts, min, max) {
        const low = min ? secondsOf(timeParts(min)) : 0;
        const high = max ? secondsOf(timeParts(max)) : 86399;
        const total = Math.min(Math.max(secondsOf(parts), low), high);

        return { h: Math.floor(total / 3600), m: Math.floor(total / 60) % 60, s: total % 60 };
    }

    /** The times offered between `min` and `max` ("H:i" or null), every `step` minutes. */
    function timesBetween(step, min = null, max = null) {
        return times(step).filter((t) => (!min || t >= min) && (!max || t <= max));
    }

    const addDays = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

    const addMonths = (date, months) => new Date(date.getFullYear(), date.getMonth() + months, 1);

    const today = () => {
        const now = new Date();

        return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    };

    /** The first day of the week for a locale: 0 Sunday … 6 Saturday. */
    function weekStartFor(locale) {
        try {
            const info = new Intl.Locale(locale);
            const firstDay = (info.getWeekInfo ? info.getWeekInfo() : info.weekInfo)?.firstDay;

            if (firstDay) {
                return firstDay % 7;
            }
        } catch (e) {
            // An unknown locale falls through to the default.
        }

        return /^en-(US|CA)$|^(ja|ko|zh|he|pt-BR)/.test(locale) ? 0 : 1;
    }

    /** Six weeks starting on the week day that contains the month's first day. */
    function grid(year, month, weekStart) {
        const first = new Date(year, month, 1);
        const start = addDays(first, -((first.getDay() - weekStart + 7) % 7));

        return Array.from({ length: 42 }, (_, i) => addDays(start, i));
    }

    /** A preset's [start, end] as dates, counted from `from`. */
    function presetRange(preset, weekStart, from = today()) {
        switch (preset) {
            case 'today':
                return [from, from];
            case 'this-week': {
                const start = addDays(from, -((from.getDay() - weekStart + 7) % 7));
                return [start, addDays(start, 6)];
            }
            case 'next-7-days':
                return [from, addDays(from, 6)];
            case 'this-month':
                return [new Date(from.getFullYear(), from.getMonth(), 1), new Date(from.getFullYear(), from.getMonth() + 1, 0)];
            case 'next-month':
                return [new Date(from.getFullYear(), from.getMonth() + 1, 1), new Date(from.getFullYear(), from.getMonth() + 2, 0)];
            case 'last-month':
                return [new Date(from.getFullYear(), from.getMonth() - 1, 1), new Date(from.getFullYear(), from.getMonth(), 0)];
            case 'this-year':
                return [new Date(from.getFullYear(), 0, 1), new Date(from.getFullYear(), 11, 31)];
            default:
                return null;
        }
    }

    /** Months ahead, kept inside the month: 31 January plus one month is the last of February. */
    function addMonthsClamped(date, months) {
        const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
        const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();

        return new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), last));
    }

    /** A single date's shortcut as a date: a named one, or an offset like +3d, +2w, +1m, +1y. */
    function presetDate(preset, from = today()) {
        const named = { today: '+0d', tomorrow: '+1d', 'in-a-week': '+1w', 'in-a-month': '+1m' };
        const match = /^\+(\d{1,3})([dwmy])$/.exec(named[preset] || preset);

        if (!match) {
            return null;
        }

        const count = +match[1];

        switch (match[2]) {
            case 'd': return addDays(from, count);
            case 'w': return addDays(from, count * 7);
            case 'm': return addMonthsClamped(from, count);
            default: return addMonthsClamped(from, count * 12);
        }
    }

    /**
     * Why a day cannot be picked, or null if it can: a disabled date (its reason, or '') or a
     * weekend. `rules`: { disableWeekends, disabled: { 'Y-m-d': reason } }.
     */
    function unavailable(date, rules) {
        const iso = toIso(date);

        if (rules.disabled && iso in rules.disabled) {
            return String(rules.disabled[iso] || '');
        }

        return rules.disableWeekends && (date.getDay() === 0 || date.getDay() === 6) ? '' : null;
    }

    /** The first day from `date` on that is not unavailable, within a year; null if none. */
    function firstAvailable(date, rules) {
        for (let i = 0; i <= 366; i++) {
            const day = addDays(date, i);

            if (unavailable(day, rules) === null) {
                return day;
            }
        }

        return null;
    }

    const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

    /* ---------------------------------------------------------------
       One picker: reads and writes its root's hidden inputs
       --------------------------------------------------------------- */

    function config(root) {
        const locale = root.dataset.wpLocale || document.documentElement.lang || 'en';
        let labels = {};

        try {
            labels = JSON.parse(root.dataset.wpLabels || '{}');
        } catch (e) {
            // Missing labels only cost the wording.
        }

        return {
            locale,
            range: root.dataset.wpMode === 'range',
            timeOnly: root.dataset.wpMode === 'time',
            minTime: parseTime(root.dataset.wpMinTime),
            maxTime: parseTime(root.dataset.wpMaxTime),
            weekStart: root.dataset.wpWeekStart !== undefined ? +root.dataset.wpWeekStart : weekStartFor(locale),
            min: parse(root.dataset.wpMin),
            max: parse(root.dataset.wpMax),
            clearable: root.hasAttribute('data-wp-clearable'),
            time: root.hasAttribute('data-wp-time'),
            step: +root.dataset.wpStep || 15,
            precision: ['minute', 'second'].includes(root.dataset.wpPrecision) ? root.dataset.wpPrecision : null,
            disableWeekends: root.hasAttribute('data-wp-disable-weekends'),
            allowUnavailable: root.hasAttribute('data-wp-allow-unavailable'),
            disabled: (() => {
                try {
                    return JSON.parse(root.dataset.wpDisabled || '{}');
                } catch (e) {
                    return {};
                }
            })(),
            marked: (() => {
                try {
                    return JSON.parse(root.dataset.wpMarked || '{}');
                } catch (e) {
                    return {};
                }
            })(),
            // To the second the value carries seconds, so the default does too.
            defaultTime: (/^\d{2}:\d{2}$/.test(root.dataset.wpDefaultTime || '') ? root.dataset.wpDefaultTime : '09:00')
                + (root.dataset.wpPrecision === 'second' ? ':00' : ''),
            labels,
        };
    }

    const input = (root, part) => root.querySelector(`[data-wp-input="${part}"]`);

    function read(root) {
        const start = parseValue(input(root, 'start')?.value);
        const end = parseValue(input(root, 'end')?.value);

        return { start: start.date, end: end.date, startTime: start.time, endTime: end.time };
    }

    /** A time of day the locale's way: "09:00" in Spanish, "9:00 AM" in American English; with its seconds when it has them. */
    function formatTime(time, locale) {
        const [hours, minutes, seconds] = time.split(':');
        const options = { hour: '2-digit', minute: '2-digit', ...(seconds !== undefined ? { second: '2-digit' } : {}) };

        return new Intl.DateTimeFormat(locale, options).format(new Date(2024, 0, 1, +hours, +minutes, +(seconds || 0)));
    }

    /** The day in the locale's own format, and its time too when there is one. */
    function format(date, locale, time = null) {
        if (!time) {
            return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
        }

        // Date and time apart, joined by a space: together Intl puts a comma between them
        // ("08/10/2026, 10:30"), which Spanish does not write.
        return `${format(date, locale)} ${formatTime(time, locale)}`;
    }

    /** Puts the current value on the trigger, and shows the clear button when there is one. */
    function paint(root) {
        const { locale, range, labels, time, timeOnly } = config(root);
        const { start, end, startTime, endTime } = read(root);
        const display = root.querySelector('[data-wp-display]');
        const clear = root.querySelector('[data-wp-clear]');

        if (timeOnly) {
            const chosen = parseTime(input(root, 'start')?.value);

            if (display) {
                display.textContent = chosen ? formatTime(chosen, locale) : labels.placeholder || '';
                display.toggleAttribute('data-wp-empty', !chosen);
            }

            if (clear) {
                clear.hidden = !chosen;
            }

            return;
        }

        let text = labels.placeholder || '';

        if (start && range) {
            text = `${format(start, locale, time && startTime)} – ${end ? format(end, locale, time && endTime) : '…'}`;
        } else if (start) {
            text = format(start, locale, time && startTime);
        }

        if (display) {
            display.textContent = text;
            display.toggleAttribute('data-wp-empty', !start);
        }

        if (clear) {
            clear.hidden = !start;
        }
    }

    /** A time picker's value: "H:i", or empty. */
    function writeTime(root, time) {
        const field = input(root, 'start');

        if (field) {
            field.value = time || '';
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
        }

        paint(root);

        root.dispatchEvent(new CustomEvent('wirepicker:change', {
            bubbles: true,
            detail: { value: time || null, start: time || null, end: null },
        }));
    }

    /**
     * Writes the dates (and, with `time`, their times: given, or the ones already there, or the
     * default) into the hidden inputs, and tells everybody.
     */
    function write(root, start, end, startTime = null, endTime = null) {
        const cfg = config(root);
        const current = read(root);
        const value = (date, time) => (date ? toIso(date) + (cfg.time ? ` ${time}` : '') : null);
        const startValue = value(start, startTime || current.startTime || cfg.defaultTime);
        const endValue = value(end, endTime || current.endTime || startTime || current.startTime || cfg.defaultTime);
        const parts = cfg.range ? { start: startValue, end: endValue } : { start: startValue };

        Object.entries(parts).forEach(([part, text]) => {
            const field = input(root, part);

            if (field) {
                field.value = text || '';
                field.dispatchEvent(new Event('input', { bubbles: true }));
                field.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });

        paint(root);

        root.dispatchEvent(new CustomEvent('wirepicker:change', {
            bubbles: true,
            detail: {
                value: cfg.range ? { start: startValue, end: endValue } : startValue,
                start: startValue,
                end: endValue,
            },
        }));
    }

    /* ---------------------------------------------------------------
       The popover: one on <body>, drawn for whichever picker is open
       --------------------------------------------------------------- */

    let popover = null;
    let open = null; // { root, view: Date (1st of month), focus: Date, anchor: Date|null, hover: Date|null }

    function element() {
        // Not just `!popover`: wire:navigate REPLACES the body, so a popover built on the
        // previous one is still referenced here while no longer being in the document. The
        // calendar then opened inside an orphan node and nothing showed up on the page.
        if (!popover || !document.body.contains(popover)) {
            popover = document.createElement('div');
            popover.className = 'wp-popover';
            popover.setAttribute('role', 'dialog');
            popover.hidden = true;
            popover.addEventListener('click', onPopoverClick);
            popover.addEventListener('mouseover', onPopoverHover);
            popover.addEventListener('change', onTimeChange);
            document.body.appendChild(popover);
        }

        return popover;
    }

    function inRange(date, cfg) {
        return (!cfg.min || date >= cfg.min) && (!cfg.max || date <= cfg.max);
    }

    /** Within min and max, and not unavailable (unless unavailable days may be picked). */
    function selectable(date, cfg) {
        return inRange(date, cfg) && (cfg.allowUnavailable || unavailable(date, cfg) === null);
    }

    function render() {
        if (!open) {
            return;
        }

        const cfg = config(open.root);

        if (cfg.timeOnly) {
            renderTimes(cfg);
            return;
        }

        const { start, end } = read(open.root);
        const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const selStart = open.anchor || start;
        const selEnd = open.anchor ? (open.hover && open.hover >= open.anchor ? open.hover : null) : end;
        const todayIso = toIso(today());
        const month = open.view.getMonth();
        const title = capitalize(new Intl.DateTimeFormat(cfg.locale, { month: 'long', year: 'numeric' }).format(open.view));
        const weekdays = Array.from({ length: 7 }, (_, i) => {
            // 2024-01-07 was a Sunday: offset from it to name each column.
            const day = new Date(2024, 0, 7 + ((cfg.weekStart + i) % 7));
            return capitalize(new Intl.DateTimeFormat(cfg.locale, { weekday: 'short' }).format(day).replace('.', ''));
        });

        const days = grid(open.view.getFullYear(), month, cfg.weekStart).map((date) => {
            const iso = toIso(date);
            const classes = ['wp-day'];
            const isStart = selStart && iso === toIso(selStart);
            const isEnd = selEnd && iso === toIso(selEnd);

            if (date.getMonth() !== month) classes.push('wp-outside');
            if (iso === todayIso && date.getMonth() === month) classes.push('wp-today');
            if (isStart || isEnd || (!cfg.range && isStart)) classes.push('wp-selected');
            if (cfg.range && isStart) classes.push('wp-start');
            if (cfg.range && isEnd) classes.push('wp-end');
            if (cfg.range && selStart && selEnd && date > selStart && date < selEnd) classes.push('wp-in-range');
            if (open.focus && iso === toIso(open.focus)) classes.push('wp-focus');

            // A day that already holds something: a dot, and its title on hover.
            const mark = iso in cfg.marked ? String(cfg.marked[iso] || '') : null;
            if (mark !== null) classes.push('wp-marked');

            // A weekend or a disabled date: painted apart from what is out of min/max, and
            // blocked unless unavailable days may be picked.
            const off = unavailable(date, cfg);
            if (off !== null) classes.push('wp-unavailable');

            const disabled = !selectable(date, cfg);
            const title = [mark, off !== null ? (off || cfg.labels.unavailable || '') : ''].filter(Boolean).join(' · ');

            return `<button type="button" class="${classes.join(' ')}" data-wp-day="${iso}"${disabled ? ' disabled' : ''}${title ? ` title="${escape(title)}"` : ''} tabindex="-1" aria-pressed="${isStart || isEnd ? 'true' : 'false'}">${date.getDate()}</button>`;
        }).join('');

        // The component sends each mode only its own shortcuts.
        const presets = Object.entries(cfg.labels.presets || {});

        // With `time`: one select under the days, or two for a range ("Inicio", "Fin"). To the
        // minute or the second, one select per unit instead of one list every `step` minutes.
        const unitSelect = (part, unit, count, chosen, label) => `<select data-wp-time-of="${part}" data-wp-unit="${unit}" aria-label="${escape(label)}">${Array.from({ length: count }, (_, v) => `<option value="${v}"${v === chosen ? ' selected' : ''}>${pad(v)}</option>`).join('')}</select>`;
        const timeSelect = (part, label, chosen) => {
            if (cfg.precision) {
                const parts = timeParts(chosen);

                return `<div class="wp-time"><span>${escape(label)}</span><span class="wp-time-units">${unitSelect(part, 'h', 24, parts.h ?? 0, cfg.labels.hours || '')}<span aria-hidden="true">:</span>${unitSelect(part, 'm', 60, parts.m ?? 0, cfg.labels.minutes || '')}${cfg.precision === 'second' ? `<span aria-hidden="true">:</span>${unitSelect(part, 's', 60, parts.s ?? 0, cfg.labels.seconds || '')}` : ''}</span></div>`;
            }

            const offered = times(cfg.step);
            const list = chosen && !offered.includes(chosen) ? [...offered, chosen].sort() : offered;

            return `<label class="wp-time"><span>${escape(label)}</span><select data-wp-time-of="${part}">${list.map((t) => `<option value="${t}"${t === chosen ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
        };
        const values = read(open.root);
        // The title zooms out: days → the year's months → twelve years, and back in by picking.
        const year = open.view.getFullYear();
        const firstYear = year - (((year % 12) + 12) % 12);
        const monthName = (m) => capitalize(new Intl.DateTimeFormat(cfg.locale, { month: 'short' }).format(new Date(2024, m, 1)).replace('.', ''));
        const monthOut = (y, m) => (cfg.min && new Date(y, m + 1, 0) < cfg.min) || (cfg.max && new Date(y, m, 1) > cfg.max);
        const yearOut = (y) => (cfg.min && y < cfg.min.getFullYear()) || (cfg.max && y > cfg.max.getFullYear());
        const cell = (attr, value, label, current, out) => `<button type="button" class="wp-cell${current ? ' wp-selected' : ''}" ${attr}="${value}"${out ? ' disabled' : ''}>${escape(label)}</button>`;

        let header;
        let body;

        if (open.zoom === 'years') {
            header = `<span class="wp-title" aria-live="polite">${firstYear} – ${firstYear + 11}</span>`;
            body = `<div class="wp-cells">${Array.from({ length: 12 }, (_, i) => cell('data-wp-year', firstYear + i, String(firstYear + i), start && start.getFullYear() === firstYear + i, yearOut(firstYear + i))).join('')}</div>`;
        } else if (open.zoom === 'months') {
            header = `<button type="button" class="wp-title wp-zoom" data-wp-zoom="years" aria-label="${escape(cfg.labels['choose-year'] || '')}" aria-live="polite">${year}</button>`;
            body = `<div class="wp-cells">${Array.from({ length: 12 }, (_, m) => cell('data-wp-month', m, monthName(m), start && start.getFullYear() === year && start.getMonth() === m, monthOut(year, m))).join('')}</div>`;
        } else {
            header = `<button type="button" class="wp-title wp-zoom" data-wp-zoom="months" aria-label="${escape(cfg.labels['choose-month'] || '')}" aria-live="polite">${escape(title)}</button>`;
            body = `<div class="wp-weekdays">${weekdays.map((name) => `<span>${escape(name)}</span>`).join('')}</div>
                <div class="wp-days" role="grid">${days}</div>`;
        }

        const timesRow = cfg.time
            ? `<div class="wp-times">${cfg.range
                ? timeSelect('start', cfg.labels['start-time'] || '', open.times.start) + timeSelect('end', cfg.labels['end-time'] || '', open.times.end)
                : timeSelect('start', cfg.labels.time || '', open.times.start)}</div>`
            : '';

        element().innerHTML = `
            ${presets.length ? `<div class="wp-presets">${presets.map(([key, label]) => `<button type="button" class="wp-preset" data-wp-preset="${key}">${escape(label)}</button>`).join('')}</div>` : ''}
            <div class="wp-calendar">
                <div class="wp-header">
                    <button type="button" class="wp-nav" data-wp-nav="-1" aria-label="${escape(cfg.labels.previous || '')}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15 18l-6-6 6-6"/></svg></button>
                    ${header}
                    <button type="button" class="wp-nav" data-wp-nav="1" aria-label="${escape(cfg.labels.next || '')}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6"/></svg></button>
                </div>
                ${body}
                ${timesRow}
                <div class="wp-footer">
                    <button type="button" class="wp-link" data-wp-today>${escape(cfg.labels.today || '')}</button>
                    <span class="wp-footer-end">
                        ${cfg.clearable ? `<button type="button" class="wp-link" data-wp-clear-all>${escape(cfg.labels.clear || '')}</button>` : ''}
                        ${cfg.time ? `<button type="button" class="wp-done" data-wp-done${values.start ? '' : ' disabled'}>${escape(cfg.labels.done || '')}</button>` : ''}
                    </span>
                </div>
            </div>`;

        element().dataset.wpSize = open.root.dataset.wpSize || 'md';
        position();
    }

    /**
     * A time picker to the minute or the second: a column per unit, each scrolling on its own,
     * the chosen value marked. Every click writes the time at once; "Done", Escape or a click
     * outside close it, so the hour can be changed after the minute.
     */
    function renderClock(cfg) {
        const label = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const parts = open.clock || (open.clock = timeParts(parseTime(input(open.root, 'start')?.value)));
        const units = cfg.precision === 'second' ? ['h', 'm', 's'] : ['h', 'm'];
        const names = { h: cfg.labels.hours, m: cfg.labels.minutes, s: cfg.labels.seconds };
        // Hours the locale's way ("07" in Spanish, "7 AM" in American English); minutes and seconds are numbers.
        const text = (unit, v) => (unit === 'h' ? new Intl.DateTimeFormat(cfg.locale, { hour: '2-digit' }).format(new Date(2024, 0, 1, v)) : pad(v));
        const scrolled = units.map((unit) => popover?.querySelector(`[data-wp-unit="${unit}"]`)?.scrollTop ?? null);
        const focused = document.activeElement?.dataset?.wpClock ? [document.activeElement.dataset.wpClock, document.activeElement.dataset.wpValue] : null;

        element().innerHTML = `
            <div class="wp-calendar">
                <div class="wp-clock">${units.map((unit) => `
                    <div class="wp-clock-col" data-wp-unit="${unit}" role="listbox" aria-label="${label(names[unit] || '')}">${Array.from({ length: unit === 'h' ? 24 : 60 }, (_, v) => `<button type="button" class="wp-cell${parts[unit] === v ? ' wp-selected' : ''}" data-wp-clock="${unit}" data-wp-value="${v}" role="option" aria-selected="${parts[unit] === v}" tabindex="-1"${clockAllows(unit, v, parts, cfg.minTime, cfg.maxTime) ? '' : ' disabled'}>${label(text(unit, v))}</button>`).join('')}</div>`).join('')}
                </div>
                <div class="wp-footer">
                    ${cfg.clearable ? `<button type="button" class="wp-link" data-wp-clear-all>${label(cfg.labels.clear || '')}</button>` : '<span></span>'}
                    <span class="wp-footer-end"><button type="button" class="wp-done" data-wp-done>${label(cfg.labels.done || '')}</button></span>
                </div>
            </div>`;

        element().dataset.wpSize = open.root.dataset.wpSize || 'md';
        position();

        // Redrawn on every click: each column keeps its scroll, and the keyboard its place.
        // Opening, each column shows its chosen value, or the hour closest to now.
        units.forEach((unit, i) => {
            const column = popover.querySelector(`[data-wp-unit="${unit}"]`);

            if (scrolled[i] !== null) {
                column.scrollTop = scrolled[i];
            } else {
                const target = column.querySelector('.wp-selected') || (unit === 'h' ? column.children[new Date().getHours()] : column.firstElementChild);
                column.scrollTop = target.offsetTop - column.clientHeight / 2 + target.clientHeight / 2;
            }
        });

        const again = focused && popover.querySelector(`[data-wp-clock="${focused[0]}"][data-wp-value="${focused[1]}"]`);
        (again || popover.querySelector('[data-wp-clock="h"].wp-selected') || popover.querySelector('[data-wp-clock="h"]:not(:disabled)'))?.focus({ preventScroll: true });
    }

    /** A time picker's popover: the times of the day in rows of four, the chosen one marked. */
    function renderTimes(cfg) {
        if (cfg.precision) {
            renderClock(cfg);
            return;
        }

        const chosen = parseTime(input(open.root, 'start')?.value);
        const offered = timesBetween(cfg.step, cfg.minTime, cfg.maxTime);
        const list = chosen && !offered.includes(chosen) ? [...offered, chosen].sort() : offered;
        const label = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

        element().innerHTML = `
            <div class="wp-calendar">
                <div class="wp-time-list" role="listbox">${list.map((t) => `<button type="button" class="wp-cell${t === chosen ? ' wp-selected' : ''}" data-wp-pick-time="${t}" role="option" aria-selected="${t === chosen}" tabindex="-1">${label(formatTime(t, cfg.locale))}</button>`).join('')}</div>
                ${cfg.clearable ? `<div class="wp-footer"><span></span><span class="wp-footer-end"><button type="button" class="wp-link" data-wp-clear-all>${label(cfg.labels.clear || '')}</button></span></div>` : ''}
            </div>`;

        element().dataset.wpSize = open.root.dataset.wpSize || 'md';
        position();

        // The chosen time in view and focused; with none, the one closest to now: a list of 96
        // would otherwise open at midnight.
        const now = new Date();
        const nowTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
        const buttons = [...popover.querySelectorAll('[data-wp-pick-time]')];
        const current = popover.querySelector('.wp-selected')
            || buttons.find((button) => button.dataset.wpPickTime >= nowTime)
            || buttons[buttons.length - 1];
        current?.scrollIntoView({ block: 'center' });
        current?.focus({ preventScroll: true });
    }

    function position() {
        if (!open || !popover) {
            return;
        }

        const trigger = open.root.getBoundingClientRect();
        const box = popover.getBoundingClientRect();
        const gap = 6;
        const below = trigger.bottom + gap;
        const top = below + box.height > window.innerHeight - 8 && trigger.top - gap - box.height > 8
            ? trigger.top - gap - box.height
            : below;
        const left = Math.min(Math.max(trigger.left, 8), window.innerWidth - box.width - 8);

        popover.style.top = `${Math.round(top)}px`;
        popover.style.left = `${Math.round(left)}px`;
    }

    /**
     * The popover lives on <body>, so a theme set on a container around the picker would
     * not reach it: it takes the picker's theme and mode with it each time it opens.
     */
    function theme(root) {
        const el = element();
        const themed = root.closest('[data-wire-theme]');
        const mode = root.closest('[data-wire-theme-mode], .dark');

        if (themed) {
            el.dataset.wireTheme = themed.dataset.wireTheme;
        } else {
            delete el.dataset.wireTheme;
        }

        if (mode) {
            el.dataset.wireThemeMode = mode.dataset.wireThemeMode || 'dark';
        } else {
            delete el.dataset.wireThemeMode;
        }
    }

    function show(root) {
        const cfg = config(root);
        const { start, startTime, endTime } = read(root);
        const focus = start || today();

        open = {
            root,
            view: new Date(focus.getFullYear(), focus.getMonth(), 1),
            focus,
            anchor: null,
            hover: null,
            zoom: 'days',
            clock: null,
            // The times on show, kept while days are being picked: a range's second click
            // must not lose the start time chosen before it.
            times: { start: startTime || cfg.defaultTime, end: endTime || startTime || cfg.defaultTime },
        };
        theme(root);
        element().hidden = false;
        root.querySelector('[data-wp-trigger]')?.setAttribute('aria-expanded', 'true');
        render();
        focusDay();
    }

    function hide(returnFocus = false) {
        if (!open) {
            return;
        }

        const trigger = open.root.querySelector('[data-wp-trigger]');
        trigger?.setAttribute('aria-expanded', 'false');
        open = null;

        if (popover) {
            popover.hidden = true;
            popover.innerHTML = '';
        }

        if (returnFocus) {
            trigger?.focus();
        }
    }

    function focusDay() {
        popover?.querySelector('.wp-focus')?.focus({ preventScroll: true });
    }

    /**
     * A day was chosen: a single date closes; a range waits for its second click. With `time`
     * the calendar stays open, for the time, until "Done", Escape or a click outside.
     */
    function choose(date) {
        const cfg = config(open.root);

        if (!selectable(date, cfg)) {
            return;
        }

        if (!cfg.range) {
            write(open.root, date, null, open.times.start);

            if (cfg.time) {
                open.focus = date;
                render();
                focusDay();
            } else {
                hide(true);
            }

            return;
        }

        if (!open.anchor) {
            open.anchor = date;
            open.focus = date;
            render();
            focusDay();
            return;
        }

        const [start, end] = date < open.anchor ? [date, open.anchor] : [open.anchor, date];
        write(open.root, start, end, open.times.start, open.times.end);

        if (cfg.time) {
            open.anchor = null;
            open.hover = null;
            open.focus = date;
            render();
            focusDay();
        } else {
            hide(true);
        }
    }

    function onPopoverClick(event) {
        const day = event.target.closest('[data-wp-day]');
        const nav = event.target.closest('[data-wp-nav]');
        const preset = event.target.closest('[data-wp-preset]');
        const time = event.target.closest('[data-wp-pick-time]');
        const unit = event.target.closest('[data-wp-clock]');

        if (unit && !unit.disabled) {
            const cfg = config(open.root);
            open.clock = clampTime({ ...open.clock, [unit.dataset.wpClock]: +unit.dataset.wpValue }, cfg.minTime, cfg.maxTime);
            writeTime(open.root, joinTime(open.clock, cfg.precision));
            renderClock(cfg);
        } else if (time) {
            writeTime(open.root, time.dataset.wpPickTime);
            hide(true);
        } else if (day && !day.disabled) {
            choose(parse(day.dataset.wpDay));
        } else if (nav) {
            // A month at a time among the days, a year among the months, twelve among the years.
            const step = { days: 1, months: 12, years: 144 }[open.zoom] * +nav.dataset.wpNav;
            open.view = addMonths(open.view, step);
            open.focus = open.view;
            render();
        } else if (event.target.closest('[data-wp-zoom]')) {
            open.zoom = event.target.closest('[data-wp-zoom]').dataset.wpZoom;
            render();
        } else if (event.target.closest('[data-wp-year]')) {
            open.view = new Date(+event.target.closest('[data-wp-year]').dataset.wpYear, open.view.getMonth(), 1);
            open.zoom = 'months';
            render();
        } else if (event.target.closest('[data-wp-month]')) {
            open.view = new Date(open.view.getFullYear(), +event.target.closest('[data-wp-month]').dataset.wpMonth, 1);
            open.focus = open.view;
            open.zoom = 'days';
            render();
            focusDay();
        } else if (preset) {
            const cfg = config(open.root);

            if (cfg.range) {
                const [start, end] = presetRange(preset.dataset.wpPreset, cfg.weekStart);
                write(open.root, start, end, open.times.start, open.times.end);
            } else {
                let date = presetDate(preset.dataset.wpPreset);

                // A shortcut that lands on an unavailable day moves on to the next one, the way
                // a deadline falling on a holiday moves to the next working day.
                if (date && !cfg.allowUnavailable) {
                    date = firstAvailable(date, cfg);
                }

                if (!date || !inRange(date, cfg)) {
                    return;
                }

                write(open.root, date, null, open.times.start);
            }

            hide(true);
        } else if (event.target.closest('[data-wp-done]')) {
            hide(true);
        } else if (event.target.closest('[data-wp-today]')) {
            const cfg = config(open.root);
            open.zoom = 'days';

            if (cfg.range) {
                open.view = new Date(today().getFullYear(), today().getMonth(), 1);
                open.focus = today();
                render();
                focusDay();
            } else {
                choose(today());
            }
        } else if (event.target.closest('[data-wp-clear-all]')) {
            config(open.root).timeOnly ? writeTime(open.root, null) : write(open.root, null, null);
            hide(true);
        }
    }

    /** A time chosen: kept for the next day picked, and written at once if there is a day. */
    function onTimeChange(event) {
        const select = event.target.closest('[data-wp-time-of]');

        if (!open || !select) {
            return;
        }

        if (select.dataset.wpUnit) {
            // One select per unit: the time is all of them together.
            const parts = {};
            select.closest('.wp-time-units').querySelectorAll('[data-wp-unit]').forEach((unit) => { parts[unit.dataset.wpUnit] = +unit.value; });
            open.times[select.dataset.wpTimeOf] = joinTime(parts, config(open.root).precision);
        } else {
            open.times[select.dataset.wpTimeOf] = select.value;
        }

        const { start, end } = read(open.root);

        if (start) {
            write(open.root, start, end, open.times.start, open.times.end);
        }
    }

    function onPopoverHover(event) {
        const day = event.target.closest('[data-wp-day]');

        if (open && open.anchor && day) {
            const hover = parse(day.dataset.wpDay);

            if (!open.hover || toIso(open.hover) !== toIso(hover)) {
                open.hover = hover;
                open.focus = hover;
                render();
                // Redrawing replaced the focused button: give the keyboard its place back.
                focusDay();
            }
        }
    }

    function onKeydown(event) {
        if (!open) {
            return;
        }

        const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

        if (event.key === 'Escape') {
            event.preventDefault();
            hide(true);
        } else if (config(open.root).timeOnly && config(open.root).precision) {
            // Among the columns: up and down within one, left and right to the next.
            const current = document.activeElement?.closest?.('[data-wp-clock]');
            const columns = [...popover.querySelectorAll('[data-wp-unit]')];

            if (current && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
                event.preventDefault();
                let next;

                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    const buttons = [...current.parentElement.querySelectorAll('[data-wp-clock]:not(:disabled)')];
                    const at = buttons.indexOf(current);
                    next = buttons[Math.min(Math.max(at + (event.key === 'ArrowUp' ? -1 : 1), 0), buttons.length - 1)];
                } else {
                    const column = columns[columns.indexOf(current.parentElement) + (event.key === 'ArrowLeft' ? -1 : 1)];
                    next = column && (column.querySelector('.wp-selected') || column.querySelector('[data-wp-clock]:not(:disabled)'));
                }

                next?.scrollIntoView({ block: 'nearest' });
                next?.focus({ preventScroll: true });
            }
        } else if (config(open.root).timeOnly) {
            // Among times: left and right one by one, up and down a row of four.
            const buttons = [...popover.querySelectorAll('[data-wp-pick-time]')];
            const at = buttons.indexOf(document.activeElement);
            const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[event.key];

            if (step && at !== -1) {
                event.preventDefault();
                const next = buttons[Math.min(Math.max(at + step, 0), buttons.length - 1)];
                next.scrollIntoView({ block: 'nearest' });
                next.focus({ preventScroll: true });
            }
        } else if (event.key in moves && open.zoom === 'days' && popover.contains(document.activeElement) && !document.activeElement.matches('select')) {
            event.preventDefault();
            open.focus = addDays(open.focus, moves[event.key]);
            if (open.anchor) open.hover = open.focus;
            open.view = new Date(open.focus.getFullYear(), open.focus.getMonth(), 1);
            render();
            focusDay();
        } else if ((event.key === 'PageUp' || event.key === 'PageDown') && open.zoom === 'days' && popover.contains(document.activeElement)) {
            event.preventDefault();
            const step = event.key === 'PageUp' ? -1 : 1;
            open.focus = new Date(open.focus.getFullYear(), open.focus.getMonth() + step, Math.min(open.focus.getDate(), 28));
            open.view = new Date(open.focus.getFullYear(), open.focus.getMonth(), 1);
            render();
            focusDay();
        }
    }

    /* ---------------------------------------------------------------
       Wiring: delegated, so pickers added later need no setup
       --------------------------------------------------------------- */

    document.addEventListener('click', (event) => {
        const trigger = event.target.closest('[data-wp-trigger]');
        const clear = event.target.closest('[data-wp-clear]');

        if (trigger) {
            const root = trigger.closest('[data-wirepicker]');
            open && open.root === root ? hide() : (hide(), show(root));
        } else if (clear) {
            const root = clear.closest('[data-wirepicker]');
            hide();
            config(root).timeOnly ? writeTime(root, null) : write(root, null, null);
        } else if (open && !event.composedPath().includes(popover)) {
            // composedPath, not contains(): a click that redraws the calendar has already
            // detached its own button by the time it reaches the document.
            hide();
        }
    });

    document.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);

    function refresh(scope = document) {
        scope.querySelectorAll('[data-wirepicker]').forEach(paint);

        if (open && !document.body.contains(open.root)) {
            hide();
        }
    }

    // Livewire writes wire:model inputs after each request (a filter reset, say): repaint then.
    document.addEventListener('livewire:init', () => {
        // After the morph and after Livewire has written the bound inputs: next frame, then a tick.
        window.Livewire.hook('commit', ({ succeed }) => succeed(() => requestAnimationFrame(() => setTimeout(() => refresh()))));
    });
    document.addEventListener('livewire:initialized', () => refresh());
    document.addEventListener('livewire:navigated', () => refresh());

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => refresh());
    } else {
        refresh();
    }

    window.Wirepicker = {
        refresh,
        close: hide,
        // The date arithmetic, exposed for tests and for anyone building on it.
        utils: { parse, parseValue, parseTime, timeParts, joinTime, clockAllows, clampTime, times, timesBetween, toIso, grid, presetRange, presetDate, addMonthsClamped, unavailable, firstAvailable, weekStartFor },
    };
})();
