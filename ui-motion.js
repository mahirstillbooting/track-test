/* ==========================================================================
   CHALOK UI MOTION, DRAGGABLE BOTTOM SHEET & ACCESSIBLE DIALOG HELPERS
   Plain JS using Motion (window.Motion.animate / press) with instant fallback
   when Motion CDN is blocked/unavailable or prefers-reduced-motion is active.
   Map logic is NEVER modified here — only calls existing ensureMapRender()
   once after a bottom-sheet snap finishes.
   ========================================================================== */

(function () {
  'use strict';

  const MOBILE_BP = 767;
  const reducedMotionQuery = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  function isMobileViewport() {
    return window.innerWidth <= MOBILE_BP;
  }

  function prefersReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function hasMotionLib() {
    return Boolean(window.Motion && typeof window.Motion.animate === 'function');
  }

  function canAnimate() {
    return hasMotionLib() && !prefersReducedMotion();
  }

  // =========================================================================
  // 1. FOCUS TRAP & SCROLL LOCK HELPERS (Section 10)
  // =========================================================================
  const FOCUSABLE_SEL = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');

  function getFocusable(container) {
    if (!container) return [];
    return Array.from(container.querySelectorAll(FOCUSABLE_SEL)).filter(
      (el) => el.offsetParent !== null && !el.closest('.hidden')
    );
  }

  function lockBodyScroll() {
    document.body.classList.add('chalok-scroll-locked');
  }

  function unlockBodyScrollIfNoneOpen() {
    const openDialogs = document.querySelectorAll(
      '.chalok-sheet-dialog:not(.hidden), .trip-modal:not(.hidden)'
    );
    if (openDialogs.length === 0) {
      document.body.classList.remove('chalok-scroll-locked');
    }
  }

  function attachFocusTrap(container, onEscape) {
    const handleKeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typeof onEscape === 'function') onEscape();
        return;
      }
      if (e.key !== 'Tab') return;
      const nodes = getFocusable(container);
      if (nodes.length === 0) {
        e.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !container.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last || !container.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKeydown);
    return () => document.removeEventListener('keydown', handleKeydown);
  }

  // =========================================================================
  // 2. NON-BLOCKING FEEDBACK BAR (Section 10: "Saved", "Deleted", errors)
  // =========================================================================
  let notifyTimer = null;

  function notify(message, variant = '') {
    const bar = document.getElementById('chalokFeedbackBar');
    if (!bar || !message) return;
    if (notifyTimer) clearTimeout(notifyTimer);

    bar.textContent = String(message);
    bar.classList.remove('hidden', 'success', 'error');
    if (variant === 'success' || variant === 'error') {
      bar.classList.add(variant);
    }

    if (canAnimate()) {
      try {
        window.Motion.animate(
          bar,
          { opacity: [0, 1], y: [10, 0] },
          { duration: 0.18, easing: 'ease-out' }
        );
      } catch (e) {}
    }

    notifyTimer = setTimeout(() => {
      bar.classList.add('hidden');
    }, variant === 'error' ? 3600 : 2200);
  }

  // =========================================================================
  // 3. ACCESSIBLE CONFIRM & PROMPT BOTTOM SHEET (Replaces confirm() / prompt())
  // =========================================================================
  let activeDialogCleanup = null;

  function openDialogSheet(opts) {
    return new Promise((resolve) => {
      const sheet = document.getElementById('chalokDialogSheet');
      const panel = document.getElementById('chalokDialogPanel');
      const backdrop = document.getElementById('chalokDialogBackdrop');
      const titleEl = document.getElementById('chalokDialogTitle');
      const msgEl = document.getElementById('chalokDialogMsg');
      const inputWrap = document.getElementById('chalokDialogInputWrap');
      const inputLabel = document.getElementById('chalokDialogInputLabel');
      const inputEl = document.getElementById('chalokDialogInput');
      const btnCancel = document.getElementById('chalokDialogCancel');
      const btnConfirm = document.getElementById('chalokDialogConfirm');

      if (!sheet || !panel || !btnCancel || !btnConfirm) {
        resolve(opts.mode === 'prompt' ? null : false);
        return;
      }

      if (typeof activeDialogCleanup === 'function') {
        activeDialogCleanup();
      }

      const prevFocus = document.activeElement;
      const isPrompt = opts.mode === 'prompt';
      let settled = false;

      if (titleEl) titleEl.textContent = opts.title || 'Confirm';
      if (msgEl) {
        msgEl.textContent = opts.message || '';
        msgEl.style.display = opts.message ? 'block' : 'none';
      }

      if (inputWrap && inputEl) {
        if (isPrompt) {
          inputWrap.classList.remove('hidden');
          if (inputLabel) inputLabel.textContent = opts.label || 'Value';
          inputEl.value = opts.defaultValue !== undefined && opts.defaultValue !== null
            ? String(opts.defaultValue)
            : '';
          inputEl.placeholder = opts.placeholder || '';
        } else {
          inputWrap.classList.add('hidden');
        }
      }

      btnCancel.textContent = opts.cancelText || 'Cancel';
      btnConfirm.textContent = opts.confirmText || 'Confirm';
      btnConfirm.classList.remove('primary', 'danger');
      btnConfirm.classList.add(opts.danger ? 'danger' : 'primary');
      btnCancel.disabled = false;
      btnConfirm.disabled = false;

      const finish = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        sheet.classList.add('hidden');
        unlockBodyScrollIfNoneOpen();
        if (prevFocus && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus(); } catch (e) {}
        }
        resolve(value);
      };

      const onCancel = () => finish(isPrompt ? null : false);
      const onConfirm = () => finish(isPrompt ? (inputEl ? inputEl.value : '') : true);
      const onBackdrop = () => finish(isPrompt ? null : false); // Backdrop NEVER confirms destructive
      const onInputKey = (e) => {
        if (isPrompt && e.key === 'Enter') {
          e.preventDefault();
          onConfirm();
        }
      };

      const detachTrap = attachFocusTrap(panel, onCancel);

      btnCancel.addEventListener('click', onCancel);
      btnConfirm.addEventListener('click', onConfirm);
      if (backdrop) backdrop.addEventListener('click', onBackdrop);
      if (inputEl) inputEl.addEventListener('keydown', onInputKey);

      const cleanup = () => {
        detachTrap();
        btnCancel.removeEventListener('click', onCancel);
        btnConfirm.removeEventListener('click', onConfirm);
        if (backdrop) backdrop.removeEventListener('click', onBackdrop);
        if (inputEl) inputEl.removeEventListener('keydown', onInputKey);
        activeDialogCleanup = null;
      };
      activeDialogCleanup = () => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(isPrompt ? null : false);
        }
      };

      sheet.classList.remove('hidden');
      lockBodyScroll();

      if (canAnimate()) {
        try {
          window.Motion.animate(
            panel,
            { y: [24, 0], opacity: [0.4, 1] },
            { duration: 0.2, easing: 'ease-out' }
          );
        } catch (e) {}
      }

      setTimeout(() => {
        if (isPrompt && inputEl) {
          inputEl.focus();
          inputEl.select();
        } else {
          // Focus Cancel on destructive confirms so accidental Enter never deletes data
          (opts.danger ? btnCancel : btnConfirm).focus();
        }
      }, 20);
    });
  }

  function confirmSheet(opts) {
    return openDialogSheet({ ...opts, mode: 'confirm' });
  }

  function promptSheet(opts) {
    return openDialogSheet({ ...opts, mode: 'prompt' });
  }

  // =========================================================================
  // 4. SHARED ACTION / MANEUVER PICKER BOTTOM SHEET
  // =========================================================================
  let activeActionCleanup = null;

  function closeActionSheet() {
    const sheet = document.getElementById('chalokActionSheet');
    if (typeof activeActionCleanup === 'function') {
      activeActionCleanup();
    }
    if (sheet) sheet.classList.add('hidden');
    unlockBodyScrollIfNoneOpen();
  }

  function openActionSheet(title, renderBodyFn) {
    const sheet = document.getElementById('chalokActionSheet');
    const panel = document.getElementById('chalokActionPanel');
    const backdrop = document.getElementById('chalokActionBackdrop');
    const titleEl = document.getElementById('chalokActionSheetTitle');
    const bodyEl = document.getElementById('chalokActionSheetBody');
    if (!sheet || !panel || !bodyEl) return;

    if (typeof activeActionCleanup === 'function') {
      activeActionCleanup();
    }

    const prevFocus = document.activeElement;
    if (titleEl) titleEl.textContent = title || 'Options';
    bodyEl.innerHTML = '';

    const doClose = () => {
      if (typeof activeActionCleanup === 'function') activeActionCleanup();
      sheet.classList.add('hidden');
      unlockBodyScrollIfNoneOpen();
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (e) {}
      }
    };

    if (typeof renderBodyFn === 'function') {
      renderBodyFn(bodyEl, doClose);
    }

    const detachTrap = attachFocusTrap(panel, doClose);
    const onBackdrop = () => doClose();
    if (backdrop) backdrop.addEventListener('click', onBackdrop);

    activeActionCleanup = () => {
      detachTrap();
      if (backdrop) backdrop.removeEventListener('click', onBackdrop);
      activeActionCleanup = null;
    };

    sheet.classList.remove('hidden');
    lockBodyScroll();

    if (canAnimate()) {
      try {
        window.Motion.animate(
          panel,
          { y: [24, 0], opacity: [0.4, 1] },
          { duration: 0.2, easing: 'ease-out' }
        );
      } catch (e) {}
    }

    setTimeout(() => {
      const first = getFocusable(panel)[0];
      if (first) first.focus();
    }, 20);
  }

  function openMenuSheet(title, items) {
    openActionSheet(title, (bodyEl, close) => {
      const list = document.createElement('div');
      list.className = 'chalok-action-list';
      items.forEach((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chalok-action-item' + (item.danger ? ' danger' : '');
        btn.innerHTML = `${item.icon ? `<i class="ph ph-${item.icon}" aria-hidden="true"></i>` : ''}<span></span>`;
        btn.querySelector('span').textContent = item.label;
        btn.addEventListener('click', () => {
          close();
          if (typeof item.onSelect === 'function') item.onSelect();
        });
        list.appendChild(btn);
      });
      bodyEl.appendChild(list);
    });
  }

  // =========================================================================
  // 5. REACT BITS PLAIN-JS EQUIVALENTS (Counter, Animated List, Stepper)
  // =========================================================================
  const counterPrevMap = new WeakMap();

  /**
   * Counter (180ms digit roll) — ONLY for fare and trip timer. Never speed/IMU.
   */
  function updateCounterText(el, nextStr) {
    if (!el) return;
    const str = String(nextStr);
    const prev = counterPrevMap.get(el);
    if (prev === str) return;
    counterPrevMap.set(el, str);

    if (!canAnimate() || prev === undefined) {
      el.textContent = str;
      return;
    }

    const wrap = document.createElement('span');
    wrap.className = 'chalok-counter-wrap';
    const chars = Array.from(str);
    const prevChars = Array.from(prev);
    const changedNodes = [];

    chars.forEach((ch, idx) => {
      const sp = document.createElement('span');
      sp.className = 'chalok-counter-char';
      sp.textContent = ch;
      const offsetPrev = prevChars[prevChars.length - (chars.length - idx)];
      if (/\d/.test(ch) && ch !== offsetPrev) {
        changedNodes.push(sp);
      }
      wrap.appendChild(sp);
    });

    el.textContent = '';
    el.appendChild(wrap);

    if (changedNodes.length > 0) {
      try {
        window.Motion.animate(
          changedNodes,
          { y: ['65%', '0%'], opacity: [0.25, 1] },
          { duration: 0.18, easing: 'ease-out' }
        );
      } catch (e) {}
    }
  }

  /**
   * Animated List — slides in ONLY a newly added row (never on initial page load).
   */
  function animateNewListRow(el) {
    if (!el || !canAnimate()) return;
    try {
      window.Motion.animate(
        el,
        { opacity: [0, 1], y: [-10, 0] },
        { duration: 0.22, easing: 'ease-out' }
      );
    } catch (e) {}
  }

  /**
   * Passenger Stepper: Request -> Waiting -> Riding
   */
  let lastPaxStep = null;

  function updatePassengerStepper(stepKey) {
    const stepper = document.getElementById('paxRideStepper');
    if (!stepper) return;
    const order = ['request', 'waiting', 'riding'];
    const targetIdx = Math.max(0, order.indexOf(stepKey));

    stepper.querySelectorAll('.pax-step').forEach((li) => {
      const key = li.getAttribute('data-step');
      const idx = order.indexOf(key);
      li.classList.toggle('done', idx < targetIdx);
      li.classList.toggle('active', idx === targetIdx);
      if (idx === targetIdx) {
        li.setAttribute('aria-current', 'step');
      } else {
        li.removeAttribute('aria-current');
      }
    });

    if (lastPaxStep && lastPaxStep !== stepKey && canAnimate()) {
      const activeDot = stepper.querySelector('.pax-step.active .pax-step-dot');
      if (activeDot) {
        try {
          window.Motion.animate(
            activeDot,
            { scale: [0.85, 1.08, 1] },
            { duration: 0.22, easing: 'ease-out' }
          );
        } catch (e) {}
      }
    }
    lastPaxStep = stepKey;
  }

  // =========================================================================
  // 6. SEGMENTED THUMB SLIDE (200ms) — Role Switch & Admin Trip|Fare
  // =========================================================================
  function syncSegmentThumb(groupEl, thumbEl, activeBtn, animate = true) {
    if (!groupEl || !thumbEl || !activeBtn) return;
    if (!isMobileViewport()) {
      groupEl.classList.remove('has-thumb');
      return;
    }

    const width = activeBtn.offsetWidth;
    const left = activeBtn.offsetLeft - 2; // matches 2px group padding
    if (width <= 0) return;

    groupEl.classList.add('has-thumb');

    if (!animate || !canAnimate()) {
      thumbEl.style.width = `${width}px`;
      thumbEl.style.transform = `translateX(${left}px)`;
      return;
    }

    try {
      window.Motion.animate(
        thumbEl,
        { x: left, width: `${width}px` },
        { duration: 0.2, easing: [0.22, 1, 0.36, 1] }
      );
    } catch (e) {
      thumbEl.style.width = `${width}px`;
      thumbEl.style.transform = `translateX(${left}px)`;
    }
  }

  function syncRoleThumb(animate = true) {
    const group = document.querySelector('.mode-toggle-group');
    const thumb = document.getElementById('modeSegThumb');
    const active = group ? group.querySelector('.mode-tab.active') : null;
    syncSegmentThumb(group, thumb, active, animate);
  }

  // =========================================================================
  // 7. ADMIN SUB-SEGMENTS (Trip | Fare on Mobile)
  // =========================================================================
  let currentAdminMobileTab = 'trip';

  function applyAdminMobileTab(tabName, animate = true) {
    currentAdminMobileTab = tabName === 'fare' ? 'fare' : 'trip';
    const seg = document.getElementById('adminSheetTabs');
    const thumb = document.getElementById('adminSegThumb');
    const btnTrip = document.getElementById('btnAdminTabTrip');
    const btnFare = document.getElementById('btnAdminTabFare');
    const recBar = document.getElementById('adminRecordingBar');
    const farePanel = document.getElementById('adminFareConfigPanel');

    const isAdminVisible =
      document.getElementById('btnAdminMode')?.classList.contains('active');

    if (seg) {
      seg.classList.toggle('hidden', !isAdminVisible);
    }
    if (btnTrip) {
      const active = currentAdminMobileTab === 'trip';
      btnTrip.classList.toggle('active', active);
      btnTrip.setAttribute('aria-selected', String(active));
    }
    if (btnFare) {
      const active = currentAdminMobileTab === 'fare';
      btnFare.classList.toggle('active', active);
      btnFare.setAttribute('aria-selected', String(active));
    }

    if (isMobileViewport() && isAdminVisible) {
      if (recBar) recBar.classList.toggle('admin-mobile-tab-hidden', currentAdminMobileTab !== 'trip');
      if (farePanel) farePanel.classList.toggle('admin-mobile-tab-hidden', currentAdminMobileTab !== 'fare');
      const activeBtn = currentAdminMobileTab === 'fare' ? btnFare : btnTrip;
      requestAnimationFrame(() => syncSegmentThumb(seg, thumb, activeBtn, animate));
      // Expand sheet to full when opening Fare editor so all inputs & 2-col preview stay unobstructed
      if (currentAdminMobileTab === 'fare' && animate && currentSheetSnap !== 'full') {
        setSheetSnap('full', true);
      }
    } else {
      if (recBar) recBar.classList.remove('admin-mobile-tab-hidden');
      if (farePanel) farePanel.classList.remove('admin-mobile-tab-hidden');
    }
  }

  // =========================================================================
  // 8. RIDE MAP DRAGGABLE BOTTOM SHEET (Peek 148 / Default 260 / Full)
  // =========================================================================
  let currentSheetSnap = 'default';
  let sheetDragActive = false;

  function getSheetSnapHeights() {
    const viewRide = document.getElementById('viewRide');
    const totalH = viewRide && viewRide.clientHeight > 0
      ? viewRide.clientHeight
      : Math.max(240, window.innerHeight - 128);

    const isLandscapeShort = window.innerHeight <= 500 && window.innerWidth > window.innerHeight;
    const peek = isLandscapeShort
      ? Math.min(112, Math.max(96, Math.round(totalH * 0.42)))
      : Math.min(148, Math.max(120, Math.round(totalH * 0.34)));
    const defaultH = isLandscapeShort
      ? peek
      : Math.min(260, Math.max(168, totalH - 160));
    const full = Math.max(defaultH + 60, totalH);
    return { peek, default: defaultH, full };
  }

  function callMapRenderOnce() {
    if (typeof window.ensureMapRender === 'function') {
      window.ensureMapRender();
    }
  }

  function setSheetSnap(snapName, animate = true) {
    const sheet = document.getElementById('rideControlsSheet');
    const handle = document.getElementById('rideSheetHandle');
    if (!sheet) return;
    if (!isMobileViewport()) {
      sheet.style.removeProperty('--sheet-height');
      sheet.style.removeProperty('height');
      return;
    }

    const snaps = getSheetSnapHeights();
    const targetSnap = snaps[snapName] !== undefined ? snapName : 'default';
    const targetH = snaps[targetSnap];
    const startH = sheet.getBoundingClientRect().height || snaps[currentSheetSnap] || snaps.default;

    currentSheetSnap = targetSnap;
    sheet.setAttribute('data-snap', targetSnap);
    if (handle) {
      handle.setAttribute('aria-expanded', String(targetSnap === 'full'));
    }

    if (!animate || !canAnimate() || Math.abs(startH - targetH) < 2) {
      sheet.style.setProperty('--sheet-height', `${targetH}px`);
      requestAnimationFrame(callMapRenderOnce);
      return;
    }

    try {
      const anim = window.Motion.animate(
        startH,
        targetH,
        {
          type: 'spring',
          stiffness: 380,
          damping: 36,
          onUpdate: (latest) => {
            sheet.style.setProperty('--sheet-height', `${Math.round(latest)}px`);
          },
          onComplete: () => {
            sheet.style.setProperty('--sheet-height', `${targetH}px`);
            callMapRenderOnce();
          }
        }
      );
      if (anim && typeof anim.finished?.then === 'function') {
        anim.finished.then(() => {
          sheet.style.setProperty('--sheet-height', `${targetH}px`);
          callMapRenderOnce();
        }).catch(() => {});
      }
    } catch (e) {
      sheet.style.setProperty('--sheet-height', `${targetH}px`);
      requestAnimationFrame(callMapRenderOnce);
    }
  }

  function initRideBottomSheet() {
    const sheet = document.getElementById('rideControlsSheet');
    const handle = document.getElementById('rideSheetHandle');
    const scrollBox = document.getElementById('rideSheetScroll');
    if (!sheet || !handle) return;

    let pointerId = null;
    let startY = 0;
    let startHeight = 260;
    let lastY = 0;
    let lastTime = 0;
    let velocityY = 0;
    let moved = false;

    handle.addEventListener('pointerdown', (e) => {
      if (!isMobileViewport()) return;
      pointerId = e.pointerId;
      startY = e.clientY;
      lastY = e.clientY;
      lastTime = performance.now();
      velocityY = 0;
      moved = false;
      sheetDragActive = true;
      startHeight = sheet.getBoundingClientRect().height || getSheetSnapHeights().default;
      try { handle.setPointerCapture(pointerId); } catch (err) {}
    });

    handle.addEventListener('pointermove', (e) => {
      if (!sheetDragActive || e.pointerId !== pointerId) return;
      const dy = startY - e.clientY; // dragging up increases height
      if (Math.abs(dy) > 5) moved = true;
      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      velocityY = (lastY - e.clientY) / dt; // px/ms upward positive
      lastY = e.clientY;
      lastTime = now;

      const snaps = getSheetSnapHeights();
      const clamped = Math.max(snaps.peek - 20, Math.min(snaps.full, startHeight + dy));
      sheet.style.setProperty('--sheet-height', `${Math.round(clamped)}px`);
    });

    const endDrag = (e) => {
      if (!sheetDragActive || (pointerId !== null && e.pointerId !== pointerId)) return;
      sheetDragActive = false;
      try { handle.releasePointerCapture(pointerId); } catch (err) {}
      pointerId = null;

      if (!moved) {
        // Tap cycles default -> full -> peek -> default
        const nextMap = { default: 'full', full: 'peek', peek: 'default' };
        setSheetSnap(nextMap[currentSheetSnap] || 'default', true);
        return;
      }

      const curH = sheet.getBoundingClientRect().height;
      const snaps = getSheetSnapHeights();

      // Flick velocity bias
      if (velocityY > 0.45) {
        setSheetSnap(currentSheetSnap === 'peek' ? 'default' : 'full', true);
        return;
      }
      if (velocityY < -0.45) {
        setSheetSnap(currentSheetSnap === 'full' ? 'default' : 'peek', true);
        return;
      }

      // Nearest snap
      const candidates = [
        { name: 'peek', dist: Math.abs(curH - snaps.peek) },
        { name: 'default', dist: Math.abs(curH - snaps.default) },
        { name: 'full', dist: Math.abs(curH - snaps.full) }
      ].sort((a, b) => a.dist - b.dist);

      setSheetSnap(candidates[0].name, true);
    };

    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);

    // Keyboard activation (Enter / Space) on handle button
    handle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const nextMap = { default: 'full', full: 'peek', peek: 'default' };
        setSheetSnap(nextMap[currentSheetSnap] || 'default', true);
      }
    });

    // Form focus inside sheet opens Full snap and stays above software keyboard (visualViewport)
    if (scrollBox) {
      scrollBox.addEventListener('focusin', (e) => {
        if (!isMobileViewport()) return;
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
          if (currentSheetSnap !== 'full') {
            setSheetSnap('full', true);
          }
          setTimeout(() => {
            try { e.target.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (err) {}
          }, 120);
        }
      });
    }

    if (window.visualViewport) {
      const onVvResize = () => {
        if (!isMobileViewport()) return;
        const vv = window.visualViewport;
        const kbHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        if (scrollBox) {
          scrollBox.style.paddingBottom = kbHeight > 60 ? `${Math.round(kbHeight + 16)}px` : '12px';
        }
        if (kbHeight <= 60 && !sheetDragActive) {
          setSheetSnap(currentSheetSnap, false);
        }
      };
      window.visualViewport.addEventListener('resize', onVvResize);
    }

    setSheetSnap('default', false);
  }

  // =========================================================================
  // 9. DISCLOSURES, STATUS CHIP DETAIL, TAP-TO-COPY, OVERFLOW & MANEUVER PICKER
  // =========================================================================
  const MANEUVER_PICKER_ITEMS = [
    { key: 'speed_breaker', label: 'Speed Breaker', icon: 'barricade' },
    { key: 'pothole', label: 'Pothole / Dip', icon: 'arrow-line-down' },
    { key: 'forward', label: 'Forward Move', icon: 'arrow-up' },
    { key: 'backward', label: 'Backward Move', icon: 'arrow-down' },
    { key: 'right_turn', label: 'Right Turn', icon: 'arrow-bend-up-right' },
    { key: 'left_turn', label: 'Left Turn', icon: 'arrow-bend-up-left' },
    { key: 'hard_brake', label: 'Hard Braking', icon: 'hand-palm' },
    { key: 'overspeeding', label: 'Overspeeding', icon: 'speedometer' }
  ];

  function syncManeuverPickerDisplay(key) {
    const item = MANEUVER_PICKER_ITEMS.find((m) => m.key === key) || MANEUVER_PICKER_ITEMS[0];
    const iconEl = document.getElementById('kinPickerIcon');
    const nameEl = document.getElementById('kinPickerName');
    if (iconEl) iconEl.className = `ph ph-${item.icon}`;
    if (nameEl) nameEl.textContent = item.label;
  }

  function initInteractiveControls() {
    // A. Status chip tap to reveal full last-active timestamp on mobile
    const statusChip = document.getElementById('mapStatusChip');
    const statusDetail = document.getElementById('mapStatusDetail');
    if (statusChip && statusDetail) {
      const toggleStatusDetail = (e) => {
        if (!isMobileViewport()) return;
        e.stopPropagation();
        const isOpen = !statusDetail.classList.contains('hidden');
        statusDetail.classList.toggle('hidden', isOpen);
        statusChip.setAttribute('aria-expanded', String(!isOpen));
      };
      statusChip.addEventListener('click', toggleStatusDetail);
      statusChip.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleStatusDetail(e);
        }
      });
      document.addEventListener('click', (e) => {
        if (!statusDetail.classList.contains('hidden') && !statusChip.contains(e.target)) {
          statusDetail.classList.add('hidden');
          statusChip.setAttribute('aria-expanded', 'false');
        }
      });
    }

    // B. Sensors & position disclosure inside Ride Map bottom sheet
    const btnSensors = document.getElementById('btnToggleSensorsDisclosure');
    const sensorsBody = document.getElementById('rideSensorsDisclosureBody');
    if (btnSensors && sensorsBody) {
      btnSensors.addEventListener('click', () => {
        const nextOpen = !sensorsBody.classList.contains('is-open');
        sensorsBody.classList.toggle('is-open', nextOpen);
        btnSensors.setAttribute('aria-expanded', String(nextOpen));
        if (nextOpen && isMobileViewport() && currentSheetSnap !== 'full') {
          setSheetSnap('full', true);
        }
      });
    }

    // C. Tap coordinates to copy on mobile
    const coordsCard = document.getElementById('rideCoordsCopyArea');
    if (coordsCard) {
      const copyCoords = async () => {
        if (!isMobileViewport()) return;
        const latTxt = (document.getElementById('coordLatVal')?.textContent || '').replace('°', '').trim();
        const lngTxt = (document.getElementById('coordLngVal')?.textContent || '').replace('°', '').trim();
        if (!latTxt || !lngTxt || latTxt === '--') return;
        const pair = `${latTxt}, ${lngTxt}`;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(pair);
          } else {
            const ta = document.createElement('textarea');
            ta.value = pair;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          notify(`Copied ${pair}`, 'success');
        } catch (err) {
          notify('Could not copy coordinates', 'error');
        }
      };
      coordsCard.addEventListener('click', copyCoords);
      coordsCard.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          copyCoords();
        }
      });
    }

    // D. Passenger Fare Policy collapsible banner
    const fareBanner = document.getElementById('paxFarePolicyBanner');
    if (fareBanner) {
      const toggleFare = () => {
        if (!isMobileViewport()) return;
        const next = !fareBanner.classList.contains('expanded');
        fareBanner.classList.toggle('expanded', next);
        fareBanner.setAttribute('aria-expanded', String(next));
      };
      fareBanner.addEventListener('click', toggleFare);
      fareBanner.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleFare();
        }
      });
    }

    // E. Admin Trip | Fare Sub-Segments
    const btnAdminTrip = document.getElementById('btnAdminTabTrip');
    const btnAdminFare = document.getElementById('btnAdminTabFare');
    if (btnAdminTrip) btnAdminTrip.addEventListener('click', () => applyAdminMobileTab('trip', true));
    if (btnAdminFare) btnAdminFare.addEventListener('click', () => applyAdminMobileTab('fare', true));

    // F. Motion Lab "How to perform" disclosure
    const btnKinGuide = document.getElementById('btnKinGuideToggle');
    const kinGuideContent = document.getElementById('kinStageTopContent');
    if (btnKinGuide && kinGuideContent) {
      btnKinGuide.addEventListener('click', () => {
        const next = !kinGuideContent.classList.contains('is-open');
        kinGuideContent.classList.toggle('is-open', next);
        btnKinGuide.setAttribute('aria-expanded', String(next));
      });
    }

    // G. Motion Lab 2x4 Maneuver Picker Sheet (drives #kinMobileSelect + dispatches change)
    const btnPicker = document.getElementById('btnKinManeuverPicker');
    const mobSelect = document.getElementById('kinMobileSelect');
    if (btnPicker && mobSelect) {
      syncManeuverPickerDisplay(mobSelect.value || 'speed_breaker');
      mobSelect.addEventListener('change', () => syncManeuverPickerDisplay(mobSelect.value));

      btnPicker.addEventListener('click', () => {
        const currentKey = mobSelect.value || 'speed_breaker';
        btnPicker.setAttribute('aria-expanded', 'true');
        openActionSheet('Select maneuver', (bodyEl, close) => {
          const grid = document.createElement('div');
          grid.className = 'chalok-maneuver-grid';
          MANEUVER_PICKER_ITEMS.forEach((m) => {
            const opt = document.createElement('button');
            opt.type = 'button';
            opt.className = 'chalok-maneuver-opt' + (m.key === currentKey ? ' active' : '');
            opt.innerHTML = `<i class="ph ph-${m.icon}" aria-hidden="true"></i><span></span>`;
            opt.querySelector('span').textContent = m.label;
            opt.addEventListener('click', () => {
              mobSelect.value = m.key;
              mobSelect.dispatchEvent(new Event('change', { bubbles: true }));
              syncManeuverPickerDisplay(m.key);
              btnPicker.setAttribute('aria-expanded', 'false');
              close();
            });
            grid.appendChild(opt);
          });
          bodyEl.appendChild(grid);
        });
      });
    }

    // H. Journeys Header Overflow ("Clear history")
    const btnTripsOverflow = document.getElementById('btnTripsOverflow');
    if (btnTripsOverflow) {
      btnTripsOverflow.addEventListener('click', () => {
        openMenuSheet('Journeys', [
          {
            label: 'Clear history',
            icon: 'trash',
            danger: true,
            onSelect: () => {
              const btnClear = document.getElementById('btnClearAllHistory');
              if (btnClear) btnClear.click();
            }
          }
        ]);
      });
    }

    // I. Motion Lab Header Overflow ("Export CSV", "Clear all")
    const btnKinOverflow = document.getElementById('btnKinOverflow');
    if (btnKinOverflow) {
      btnKinOverflow.addEventListener('click', () => {
        openMenuSheet('Motion Lab', [
          {
            label: 'Export CSV',
            icon: 'download-simple',
            onSelect: () => {
              const btnExp = document.getElementById('btnExportAllKinematics');
              if (btnExp) btnExp.click();
            }
          },
          {
            label: 'Clear all',
            icon: 'trash',
            danger: true,
            onSelect: () => {
              const btnClr = document.getElementById('btnClearAllKinematics');
              if (btnClr) btnClr.click();
            }
          }
        ]);
      });
    }

    // J. Motion Lab Mobile Sort Icon Button (toggles #kinSortSelect)
    const btnKinSortMobile = document.getElementById('btnKinSortMobile');
    const kinSortSelect = document.getElementById('kinSortSelect');
    if (btnKinSortMobile && kinSortSelect) {
      btnKinSortMobile.addEventListener('click', () => {
        kinSortSelect.value = kinSortSelect.value === 'latest' ? 'oldest' : 'latest';
        kinSortSelect.dispatchEvent(new Event('change', { bubbles: true }));
        notify(kinSortSelect.value === 'latest' ? 'Sorted: Latest first' : 'Sorted: Oldest first');
      });
    }

    // K. Escape key closes existing Trip / KinTable / IncomingReq modals cleanly
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      // If our confirm/action sheet is open, its own trap handles Escape
      if (!document.getElementById('chalokDialogSheet')?.classList.contains('hidden')) return;
      if (!document.getElementById('chalokActionSheet')?.classList.contains('hidden')) return;

      const tripModal = document.getElementById('tripModal');
      if (tripModal && !tripModal.classList.contains('hidden')) {
        document.getElementById('btnCloseModal')?.click();
        return;
      }
      const kinModal = document.getElementById('kinTableModal');
      if (kinModal && !kinModal.classList.contains('hidden')) {
        document.getElementById('btnCloseKinTableModal')?.click();
        return;
      }
      const reqModal = document.getElementById('driverIncomingReqModal');
      if (reqModal && !reqModal.classList.contains('hidden')) {
        document.getElementById('btnCloseDriverReqModal')?.click();
      }
    });

    // L. Subtle press scale 0.97 on interactive action buttons (Section 4)
    if (canAnimate() && typeof window.Motion.press === 'function') {
      const pressTargets = document.querySelectorAll(
        '.btn-gm-primary, .btn-gm-danger, .btn-kin-record, .floating-recenter-btn, .kin-maneuver-picker-btn, .chalok-sheet-btn'
      );
      pressTargets.forEach((btn) => {
        try {
          window.Motion.press(btn, () => {
            window.Motion.animate(btn, { scale: 0.97 }, { duration: 0.08 });
            return () => {
              window.Motion.animate(btn, { scale: 1 }, { duration: 0.12 });
            };
          });
        } catch (e) {}
      });
    }
  }

  // =========================================================================
  // 10. INIT & RESIZE SYNC
  // =========================================================================
  function initAll() {
    initRideBottomSheet();
    initInteractiveControls();
    requestAnimationFrame(() => {
      syncRoleThumb(false);
      applyAdminMobileTab(currentAdminMobileTab, false);
    });

    let resizeTimer = null;
    const syncThumbsNow = () => {
      syncRoleThumb(false);
      applyAdminMobileTab(currentAdminMobileTab, false);
    };

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncThumbsNow);
      const roleGroup = document.querySelector('.mode-toggle-group');
      const adminGroup = document.getElementById('adminSheetTabs');
      if (roleGroup) ro.observe(roleGroup);
      if (adminGroup) ro.observe(adminGroup);
    }

    window.addEventListener('resize', () => {
      syncThumbsNow();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        syncThumbsNow();
        setSheetSnap(currentSheetSnap, false);
      }, 60);
    });

    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        syncRoleThumb(false);
        applyAdminMobileTab(currentAdminMobileTab, false);
        setSheetSnap('default', false);
      }, 220);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }

  // Expose public API for app.js
  window.ChalokUI = {
    confirm: confirmSheet,
    prompt: promptSheet,
    notify,
    openMenuSheet,
    openActionSheet,
    closeActionSheet,
    updateCounterText,
    animateNewListRow,
    updatePassengerStepper,
    syncRoleThumb,
    applyAdminMobileTab,
    syncManeuverPickerDisplay,
    setSheetSnap,
    isMobileViewport,
    lockBodyScroll,
    unlockBodyScrollIfNoneOpen
  };
})();
