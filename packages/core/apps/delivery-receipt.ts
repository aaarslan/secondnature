import { App } from '@modelcontextprotocol/ext-apps';
import { formatReceiptTests } from './receipt-tests.js';
import {
  asString,
  asStringArray,
  badge,
  clear,
  el,
  extractErrorMessage,
  extractStructuredPayload,
  finishHostStyling,
  initHostStyling,
  isRecord,
  renderStateCard,
  shortHash,
  toFileUri,
  tryOpenInAuxPane,
  type BadgeTone
} from './shared.js';

type ReceiptTabId = 'overview' | 'requirements' | 'reviews' | 'integrity';
type SeverityFilter = 'all' | 'blocking' | 'non_blocking' | 'theoretical';

function evidenceTone(level: string): BadgeTone {
  if (level === 'engine_verified' || level === 'receipt_parsed') {
    return 'success';
  }
  if (level === 'agent_reported' || level === 'carried_over') {
    return 'info';
  }
  if (level === 'unverified' || level === 'stale') {
    return 'warn';
  }
  return 'neutral';
}

function verdictTone(verdict: string): BadgeTone {
  if (verdict === 'VERIFIED' || verdict === 'pass' || verdict === 'approve') {
    return 'success';
  }
  if (verdict === 'OPEN' || verdict === 'REVIEW_OPEN') {
    return 'warn';
  }
  if (verdict === 'fail' || verdict === 'block') {
    return 'danger';
  }
  return 'neutral';
}

function countRubricPasses(rubric: unknown): { passed: number; total: number } {
  if (!isRecord(rubric)) {
    return { passed: 0, total: 0 };
  }
  const keys = Object.keys(rubric);
  const passed = keys.filter((k) => rubric[k] === true).length;
  return { passed, total: keys.length };
}

function renderReceipt(app: App, root: HTMLElement, payload: Record<string, unknown>): void {
  clear(root);

  const receipt = isRecord(payload.receipt) ? payload.receipt : payload;
  const verdict = asString(receipt.verdict, asString(payload.verdict, 'OPEN'));
  const scope = asString(receipt.scope, asString(payload.scope, 'build'));
  if (payload.compact === true) {
    const details = [
      ...asStringArray(receipt.unmetConditions),
      'Ask for the full receipt to inspect all requirements, evidence and residual risks.'
    ];
    renderStateCard(root, `Secondnature · Compact receipt (${scope})`, verdict, details.join(' '));
    return;
  }
  const summary = isRecord(receipt.summary) ? receipt.summary : {};
  const integrity = isRecord(receipt.integrity) ? receipt.integrity : {};
  const tests = isRecord(receipt.tests) ? receipt.tests : undefined;
  const parsedReceipt = tests && isRecord(tests.parsedReceipt) ? tests.parsedReceipt : undefined;
  const visualQa = isRecord(receipt.visualQa) ? receipt.visualQa : undefined;
  const reviews = isRecord(receipt.reviews) ? receipt.reviews : {};
  const checks = Array.isArray(receipt.checks) ? receipt.checks.filter(isRecord) : [];
  const requirements = Array.isArray(receipt.requirements) ? receipt.requirements.filter(isRecord) : [];
  const residualRisks = Array.isArray(receipt.residualRisks) ? receipt.residualRisks.filter(isRecord) : [];
  const unmetConditions = asStringArray(receipt.unmetConditions);
  const audit = integrity && isRecord(integrity.antiRewardHacking) ? integrity.antiRewardHacking : undefined;
  const receiptPath = asString(receipt.receiptPath, asString(payload.receiptPath));
  const workspacePath = asString(receipt.workspacePath, asString(payload.workspacePath));
  const revisionId = asString(integrity.revisionId, asString(receipt.revisionId));
  const workflowMode = asString(summary.workflowMode, asString(receipt.workflowMode, 'full'));
  const reviewTopology = asString(summary.reviewTopology, asString(receipt.reviewTopology, 'dual_parallel'));
  const ticketQaMode = asString(summary.ticketQaMode, asString(receipt.ticketQaMode, 'required_multi_ticket'));
  const distinctReviewers =
    typeof summary.distinctReviewersCount === 'number' ? summary.distinctReviewersCount : undefined;

  const statusBar = el('div', 'sn-status sn-hidden');
  statusBar.setAttribute('role', 'status');
  statusBar.setAttribute('aria-live', 'polite');

  const setStatus = (msg: string, tone: 'neutral' | 'error' | 'success' = 'neutral'): void => {
    statusBar.textContent = msg;
    statusBar.className =
      tone === 'error'
        ? 'sn-status sn-status-error'
        : tone === 'success'
          ? 'sn-status sn-status-success'
          : 'sn-status';
  };

  const heroClass =
    verdict === 'VERIFIED' ? 'sn-card sn-hero sn-hero-verified' : 'sn-card sn-hero sn-hero-open';
  const hero = el('section', heroClass);
  const titleGroup = el('div', 'sn-title-group');
  titleGroup.append(
    el('div', 'sn-eyebrow', `Secondnature · Delivery Receipt (${scope})`),
    el('h1', 'sn-title', verdict === 'VERIFIED' ? 'Verified Delivery' : `Delivery ${verdict}`),
    el(
      'p',
      'sn-subtitle',
      revisionId ? `Revision ${revisionId}` : 'Current workspace snapshot'
    )
  );

  const badges = el('div', 'sn-badges');
  badges.appendChild(badge(verdict, verdictTone(verdict)));
  badges.appendChild(badge(workflowMode === 'focused' ? 'Focused' : 'Full', 'info'));
  badges.appendChild(badge(reviewTopology, 'neutral'));
  badges.appendChild(badge(ticketQaMode === 'optional_single_ticket' ? 'QA optional' : 'QA required', 'neutral'));
  if (distinctReviewers !== undefined) {
    badges.appendChild(badge(`${distinctReviewers} reviewer${distinctReviewers === 1 ? '' : 's'}`, 'neutral'));
  }
  hero.append(titleGroup, badges);
  root.appendChild(hero);

  const kpiGrid = el('section', 'sn-kpi-grid');
  const passedCount = summary.requirementsVerifiedByPassingTests ?? summary.requirementsPassed;
  const reqPassed = typeof passedCount === 'number' ? passedCount : 0;
  const reqTotal = typeof summary.requirementsTotal === 'number' ? summary.requirementsTotal : requirements.length;
  const kpiReq = el('div', 'sn-kpi');
  kpiReq.append(
    el('div', 'sn-kpi-label', 'Requirements'),
    el('div', 'sn-kpi-value', `${reqPassed}/${reqTotal}`),
    el('div', 'sn-kpi-meta', reqPassed === reqTotal && reqTotal > 0 ? 'All passing' : `${Math.max(0, reqTotal - reqPassed)} open`)
  );

  const criteriaLabel = asString(summary.criteriaCoverageLabel, 'N/A');
  const kpiCriteria = el('div', 'sn-kpi');
  kpiCriteria.append(
    el('div', 'sn-kpi-label', 'Acceptance Checks'),
    el('div', 'sn-kpi-value', criteriaLabel),
    el(
      'div',
      'sn-kpi-meta',
      typeof summary.legacyRequirementOnlyRequirementsCount === 'number' &&
        summary.legacyRequirementOnlyRequirementsCount > 0
        ? `${summary.legacyRequirementOnlyRequirementsCount} requirement-only`
        : 'Criterion-linked'
    )
  );

  const testsCheck = checks.find((c) => asString(c.id) === 'end_of_phase_tests' || asString(c.id) === 'tests');
  const testsLevel = testsCheck ? asString(testsCheck.evidenceLevel, parsedReceipt ? 'receipt_parsed' : 'agent_reported') : tests ? (parsedReceipt ? 'receipt_parsed' : 'agent_reported') : 'unverified';
  const kpiTests = el('div', 'sn-kpi');
  const counts = parsedReceipt && formatReceiptTests(parsedReceipt);
  const testValue = counts?.value ?? (tests ? (tests.passed === true ? 'Passed' : 'Failed') : 'None');
  kpiTests.append(
    el('div', 'sn-kpi-label', 'Tests'),
    el('div', 'sn-kpi-value', testValue),
    badge(testsLevel, evidenceTone(testsLevel))
  );
  if (counts?.detail) {
    kpiTests.appendChild(el('div', 'sn-kpi-meta', counts.detail));
  }

  const hostSurface = visualQa ? asString(visualQa.hostSurface) : '';
  const visualSurface = visualQa ? asString(visualQa.surface) : '';
  const isUnverifiedVisual =
    visualSurface.toUpperCase().includes('UNVERIFIED_VISUAL') ||
    hostSurface.startsWith('unverified_');
  const rubricCounts = visualQa ? countRubricPasses(visualQa.rubric) : { passed: 0, total: 0 };
  const kpiVisual = el('div', 'sn-kpi');
  kpiVisual.append(
    el('div', 'sn-kpi-label', 'Visual QA'),
    el(
      'div',
      'sn-kpi-value',
      !visualQa
        ? scope === 'standalone' && !hostSurface
          ? 'N/A'
          : 'Unverified'
        : isUnverifiedVisual
          ? 'Unverified'
          : rubricCounts.total > 0
            ? `${rubricCounts.passed}/${rubricCounts.total}`
            : visualQa.passed === true
              ? 'Passed'
              : 'Open'
    ),
    visualQa
      ? badge(
          hostSurface || (isUnverifiedVisual ? 'UNVERIFIED_VISUAL' : 'recorded'),
          isUnverifiedVisual ? 'warn' : visualQa.passed === true ? 'success' : 'warn'
        )
      : badge('not_recorded', 'neutral')
  );

  kpiGrid.append(kpiReq, kpiCriteria, kpiTests, kpiVisual);
  root.appendChild(kpiGrid);

  let activeTab: ReceiptTabId = 'overview';
  let severityFilter: SeverityFilter = 'all';

  const tabBar = el('nav', 'sn-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', 'Delivery receipt sections');

  const panel = el('section', 'sn-card');
  panel.setAttribute('role', 'tabpanel');

  const tabs: Array<{ id: ReceiptTabId; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'requirements', label: 'Requirements' },
    { id: 'reviews', label: 'Reviews & Findings' },
    { id: 'integrity', label: 'Integrity & Audit' }
  ];

  const tabButtons = new Map<ReceiptTabId, HTMLButtonElement>();

  const renderOverview = (): void => {
    const provTitle = el('h2', 'sn-section-title', `Gate Provenance (${checks.length})`);
    panel.appendChild(provTitle);
    if (checks.length === 0) {
      panel.appendChild(el('p', 'sn-empty', 'No gate checks present.'));
    } else {
      const grid = el('div', 'sn-checks');
      for (const chk of checks) {
        const card = el('div', 'sn-check-item');
        const top = el('div', 'sn-row');
        const label = asString(chk.label, asString(chk.id, 'Gate'));
        const status = asString(chk.status, 'unknown');
        const level = asString(chk.evidenceLevel, 'unknown');
        top.append(el('strong', undefined, label), badge(status, verdictTone(status)));
        card.append(top, badge(level, evidenceTone(level)));
        const detail = asString(chk.detail);
        if (detail) {
          card.appendChild(el('div', 'sn-muted', detail));
        }
        grid.appendChild(card);
      }
      panel.appendChild(grid);
    }

    const blockersTitle = el('h2', 'sn-section-title', `Open Blockers (${unmetConditions.length})`);
    blockersTitle.style.marginTop = '16px';
    panel.appendChild(blockersTitle);
    if (unmetConditions.length === 0) {
      panel.appendChild(el('p', 'sn-empty', 'No open blockers recorded.'));
    } else {
      const list = el('ul', 'sn-bullets');
      for (const item of unmetConditions) {
        list.appendChild(el('li', undefined, item));
      }
      panel.appendChild(list);
    }

    const risksTitle = el('h2', 'sn-section-title', `Residual Risks (${residualRisks.length})`);
    risksTitle.style.marginTop = '16px';
    panel.appendChild(risksTitle);
    if (residualRisks.length === 0) {
      panel.appendChild(el('p', 'sn-empty', 'No residual risks recorded.'));
    } else {
      const list = el('ul', 'sn-list');
      for (const risk of residualRisks) {
        const li = el('li', 'sn-list-item');
        const top = el('div', 'sn-badges');
        const sev = asString(risk.severity, 'notice');
        top.append(
          badge(asString(risk.source, 'note'), 'neutral'),
          badge(sev, sev === 'blocking' ? 'danger' : sev === 'non_blocking' ? 'warn' : 'info')
        );
        li.append(top, el('div', undefined, asString(risk.summary)));
        const ev = asString(risk.evidence);
        if (ev) {
          li.appendChild(el('div', 'sn-muted', ev));
        }
        list.appendChild(li);
      }
      panel.appendChild(list);
    }
  };

  const renderRequirements = (): void => {
    panel.appendChild(el('h2', 'sn-section-title', `Requirement Traceability (${requirements.length})`));
    if (requirements.length === 0) {
      panel.appendChild(el('p', 'sn-empty', 'No requirements recorded for this scope.'));
      return;
    }
    const list = el('ul', 'sn-list');
    for (const row of requirements) {
      const li = el('li', 'sn-list-item');
      const top = el('div', 'sn-row');
      const left = el('div', 'sn-badges');
      left.appendChild(badge(asString(row.id, 'REQ'), 'info'));
      const status = asString(row.testStatus, 'unverified');
      left.appendChild(badge(status, verdictTone(status)));
      const tickets = asStringArray(row.ticketIds);
      if (tickets.length > 0) {
        left.appendChild(badge(`Tickets: ${tickets.join(', ')}`, 'neutral'));
      }
      top.appendChild(left);
      li.append(top, el('div', undefined, asString(row.text)));

      const passSuites = asStringArray(row.passingTestSuites);
      const failSuites = asStringArray(row.failingTestSuites);
      if (passSuites.length > 0 || failSuites.length > 0) {
        const meta = el('div', 'sn-muted');
        const parts: string[] = [];
        if (passSuites.length > 0) {
          parts.push(`Pass: ${passSuites.join(', ')}`);
        }
        if (failSuites.length > 0) {
          parts.push(`Fail: ${failSuites.join(', ')}`);
        }
        meta.textContent = parts.join(' · ');
        li.appendChild(meta);
      }

      const criteria = Array.isArray(row.criteria) ? row.criteria.filter(isRecord) : [];
      if (criteria.length > 0) {
        const cList = el('ul', 'sn-bullets');
        for (const chk of criteria) {
          const cStatus = asString(chk.testStatus, 'unverified');
          cList.appendChild(el('li', undefined, `[${cStatus}] ${asString(chk.criterion)}`));
        }
        li.appendChild(cList);
      }
      list.appendChild(li);
    }
    panel.appendChild(list);
  };

  const renderReviews = (): void => {
    const slots: Array<{ key: string; label: string; record: Record<string, unknown> | undefined }> = [
      { key: 'maintainer', label: 'Maintainer Review', record: isRecord(reviews.maintainer) ? reviews.maintainer : undefined },
      { key: 'edge_cases', label: 'Edge Cases Review', record: isRecord(reviews.edge_cases) ? reviews.edge_cases : undefined }
    ];

    const summaryGrid = el('div', 'sn-grid-2');
    for (const slot of slots) {
      const card = el('div', 'sn-list-item');
      const top = el('div', 'sn-row');
      top.appendChild(el('strong', undefined, slot.label));
      if (slot.record) {
        const v = asString(slot.record.verdict, 'unknown');
        const badgesWrap = el('div', 'sn-badges');
        if (slot.record.combinedReview === true) {
          badgesWrap.appendChild(badge('Combined (Focused)', 'info'));
        }
        badgesWrap.appendChild(badge(v, verdictTone(v)));
        top.appendChild(badgesWrap);
        card.appendChild(top);
        const reviewer = asString(slot.record.reviewerWorkerId, 'unknown');
        card.appendChild(el('div', 'sn-muted', `Reviewer: ${reviewer}`));
      } else {
        top.appendChild(badge('not_recorded', 'warn'));
        card.appendChild(top);
      }
      summaryGrid.appendChild(card);
    }
    panel.appendChild(summaryGrid);

    const allFindings: Array<{ slotLabel: string; lens: string; finding: Record<string, unknown> }> = [];
    for (const slot of slots) {
      if (!slot.record || !Array.isArray(slot.record.findings)) {
        continue;
      }
      for (const f of slot.record.findings) {
        if (!isRecord(f)) {
          continue;
        }
        allFindings.push({
          slotLabel: slot.label,
          lens: asString(f.lens, slot.key),
          finding: f
        });
      }
    }

    const heading = el('h2', 'sn-section-title', `Findings (${allFindings.length})`);
    heading.style.marginTop = '16px';
    panel.appendChild(heading);

    const pills = el('div', 'sn-pills');
    const filterOptions: Array<{ id: SeverityFilter; label: string }> = [
      { id: 'all', label: 'All' },
      { id: 'blocking', label: 'Blocking' },
      { id: 'non_blocking', label: 'Non-blocking' },
      { id: 'theoretical', label: 'Theoretical' }
    ];
    for (const opt of filterOptions) {
      const btn = el('button', 'sn-pill', opt.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', severityFilter === opt.id ? 'true' : 'false');
      btn.addEventListener('click', () => {
        severityFilter = opt.id;
        renderPanel();
      });
      pills.appendChild(btn);
    }
    panel.appendChild(pills);

    const filtered = allFindings.filter(
      (item) => severityFilter === 'all' || asString(item.finding.severity) === severityFilter
    );
    if (filtered.length === 0) {
      panel.appendChild(el('p', 'sn-empty', 'No findings match the selected severity filter.'));
      return;
    }

    const list = el('ul', 'sn-list');
    for (const item of filtered) {
      const f = item.finding;
      const sev = asString(f.severity, 'non_blocking');
      const li = el('li', 'sn-list-item');
      const top = el('div', 'sn-badges');
      top.append(
        badge(item.lens, 'info'),
        badge(sev, sev === 'blocking' ? 'danger' : sev === 'non_blocking' ? 'warn' : 'neutral'),
        badge(f.resolved === true ? 'resolved' : 'open', f.resolved === true ? 'success' : 'warn')
      );
      if (f.refutationAttempted === true) {
        top.appendChild(badge('refutation attempted', 'info'));
      }
      li.append(top, el('strong', undefined, asString(f.summary)));
      const evidence = asString(f.evidence);
      if (evidence) {
        li.appendChild(el('div', 'sn-muted', evidence));
      }
      const empirical = asString(f.empiricalCheck);
      if (empirical) {
        li.appendChild(el('div', 'sn-code-block', `Empirical check: ${empirical}`));
      }
      list.appendChild(li);
    }
    panel.appendChild(list);
  };

  const renderIntegrity = (): void => {
    const headerRow = el('div', 'sn-row');
    headerRow.appendChild(el('h2', 'sn-section-title', 'Integrity & Digests'));
    if (receiptPath) {
      const uri = toFileUri(receiptPath);
      if (uri) {
        const openReceiptBtn = el('button', 'sn-btn', 'Open receipt.md');
        openReceiptBtn.type = 'button';
        openReceiptBtn.addEventListener('click', () => {
          void tryOpenInAuxPane(app, 'fileView', uri, setStatus);
        });
        headerRow.appendChild(openReceiptBtn);
      }
    }
    panel.appendChild(headerRow);

    const kv = el('dl', 'sn-kv');
    const addKv = (label: string, value: string): void => {
      kv.append(el('dt', undefined, label), el('dd', 'sn-mono', value));
    };
    const matchVal = integrity.workspaceMatchesManifest;
    addKv('Workspace matches manifest', matchVal === true ? 'yes' : matchVal === false ? 'no' : 'unknown');
    addKv('Workspace digest', integrity.workspaceDigest ? shortHash(asString(integrity.workspaceDigest)) : 'none');
    addKv('Proposal hash', integrity.proposalHash ? shortHash(asString(integrity.proposalHash)) : 'none');
    addKv('Preview content hash', integrity.previewContentHash ? shortHash(asString(integrity.previewContentHash)) : 'none');
    addKv('Preview metadata hash', integrity.previewHash ? shortHash(asString(integrity.previewHash)) : 'none');
    addKv('Artifact digest', integrity.artifactDigest ? shortHash(asString(integrity.artifactDigest)) : 'none');
    panel.appendChild(kv);

    const auditTitle = el('h2', 'sn-section-title', 'Anti-Reward-Hacking Audit');
    auditTitle.style.marginTop = '16px';
    panel.appendChild(auditTitle);

    if (!audit) {
      panel.appendChild(el('p', 'sn-empty', 'No anti-reward-hacking diff audit attached.'));
    } else {
      const auditBadges = el('div', 'sn-badges');
      auditBadges.append(
        badge(audit.passed === true ? 'passed' : 'blocked', audit.passed === true ? 'success' : 'danger'),
        badge(`${String(audit.scannedFiles ?? 0)} files scanned`, 'neutral'),
        badge(`${String(audit.blockingCount ?? 0)} blocking`, Number(audit.blockingCount ?? 0) > 0 ? 'danger' : 'neutral'),
        badge(`${String(audit.warningCount ?? 0)} warnings`, Number(audit.warningCount ?? 0) > 0 ? 'warn' : 'neutral'),
        badge(`${String(audit.waivedCount ?? 0)} waived`, Number(audit.waivedCount ?? 0) > 0 ? 'info' : 'neutral')
      );
      panel.appendChild(auditBadges);

      const findings = Array.isArray(audit.findings) ? audit.findings.filter(isRecord) : [];
      if (findings.length > 0) {
        const fList = el('ul', 'sn-list');
        fList.style.marginTop = '8px';
        for (const f of findings) {
          const li = el('li', 'sn-list-item');
          const top = el('div', 'sn-badges');
          const waived = f.waived === true;
          top.append(
            badge(asString(f.code, 'AUDIT'), waived ? 'info' : f.severity === 'blocking' ? 'danger' : 'warn'),
            badge(waived ? 'waived' : asString(f.severity, 'warning'), waived ? 'info' : f.severity === 'blocking' ? 'danger' : 'warn')
          );
          li.append(top, el('div', 'sn-mono', asString(f.file)));
          li.appendChild(el('div', undefined, asString(f.reason)));
          if (waived && typeof f.waiverReason === 'string' && f.waiverReason) {
            li.appendChild(el('div', 'sn-muted', `Waiver: ${f.waiverReason}`));
          }
          const snippet = asString(f.snippet);
          if (snippet) {
            li.appendChild(el('div', 'sn-code-block', snippet));
          }
          fList.appendChild(li);
        }
        panel.appendChild(fList);
      }
    }

    const changedFiles = asStringArray(integrity.changedFiles);
    const filesTitle = el('h2', 'sn-section-title', `Changed Files (${changedFiles.length})`);
    filesTitle.style.marginTop = '16px';
    panel.appendChild(filesTitle);
    if (changedFiles.length === 0) {
      panel.appendChild(el('p', 'sn-empty', 'No changed files listed.'));
    } else {
      const fList = el('ul', 'sn-list');
      for (const rel of changedFiles) {
        const li = el('li', 'sn-list-item');
        const full = workspacePath && !rel.startsWith('/') ? `${workspacePath.replace(/\/$/, '')}/${rel}` : rel;
        const uri = workspacePath || rel.startsWith('/') ? toFileUri(full) : undefined;
        if (uri) {
          const btn = el('button', 'sn-btn sn-btn-link sn-mono', rel);
          btn.type = 'button';
          btn.addEventListener('click', () => {
            void tryOpenInAuxPane(app, 'fileView', uri, setStatus);
          });
          li.appendChild(btn);
        } else {
          li.appendChild(el('span', 'sn-mono', rel));
        }
        fList.appendChild(li);
      }
      panel.appendChild(fList);
    }
  };

  const renderPanel = (): void => {
    for (const [id, btn] of tabButtons.entries()) {
      const selected = id === activeTab;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', `sn-tab-${activeTab}`);
    panel.id = `sn-panel-${activeTab}`;
    clear(panel);
    if (activeTab === 'overview') {
      renderOverview();
    } else if (activeTab === 'requirements') {
      renderRequirements();
    } else if (activeTab === 'reviews') {
      renderReviews();
    } else {
      renderIntegrity();
    }
  };

  const selectTab = (id: ReceiptTabId, focusBtn = false): void => {
    activeTab = id;
    renderPanel();
    if (focusBtn) {
      tabButtons.get(id)?.focus();
    }
  };

  tabs.forEach((tab, idx) => {
    const btn = el('button', 'sn-tab', tab.label);
    btn.type = 'button';
    btn.id = `sn-tab-${tab.id}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-controls', `sn-panel-${tab.id}`);
    btn.addEventListener('click', () => selectTab(tab.id));
    btn.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        selectTab(tabs[(idx + 1) % tabs.length]!.id, true);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        selectTab(tabs[(idx - 1 + tabs.length) % tabs.length]!.id, true);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        selectTab(tabs[0]!.id, true);
      } else if (ev.key === 'End') {
        ev.preventDefault();
        selectTab(tabs[tabs.length - 1]!.id, true);
      }
    });
    tabButtons.set(tab.id, btn);
    tabBar.appendChild(btn);
  });

  root.append(tabBar, panel, statusBar);
  renderPanel();
}

declare const __SECONDNATURE_APP_VERSION__: string;

const root = document.getElementById('app');
if (root) {
  const app = new App({ name: 'secondnature-delivery-receipt', version: __SECONDNATURE_APP_VERSION__ }, {});
  renderStateCard(root, 'Secondnature · Delivery Receipt', 'Loading receipt', 'Waiting for delivery receipt data from the host.');
  initHostStyling(app);

  app.ontoolinput = () => {
    renderStateCard(root, 'Secondnature · Delivery Receipt', 'Generating receipt', 'Collecting digests, test receipts, and review results.');
  };

  app.ontoolcancelled = () => {
    renderStateCard(root, 'Secondnature · Delivery Receipt', 'Receipt cancelled', 'The tool call was cancelled before completing.', 'warn');
  };

  app.ontoolresult = (result) => {
    const raw = result as unknown as Record<string, unknown>;
    if (raw.isError) {
      renderStateCard(root, 'Secondnature · Delivery Receipt', 'Receipt error', extractErrorMessage(raw), 'danger');
      return;
    }
    const payload = extractStructuredPayload(raw);
    if (!payload) {
      renderStateCard(root, 'Secondnature · Delivery Receipt', 'Unavailable', 'No structured receipt payload was received.', 'warn');
      return;
    }
    renderReceipt(app, root, payload);
  };

  void app.connect().then(() => {
    finishHostStyling(app);
  }).catch(() => {
    renderStateCard(root, 'Secondnature · Delivery Receipt', 'Connection failed', 'Unable to connect to the host UI bridge.', 'danger');
  });
}
