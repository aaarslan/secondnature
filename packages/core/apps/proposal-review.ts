import { App } from '@modelcontextprotocol/ext-apps';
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
  tryOpenInAuxPane
} from './shared.js';

interface RequirementSummary {
  id: string;
  text: string;
  criteriaCount: number;
}

interface TicketSummary {
  id: string;
  title: string;
  discipline: string;
  ownedPaths: string[];
  requirementIds: string[];
  status?: string;
}

function parseRequirements(value: unknown): RequirementSummary[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: RequirementSummary[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const id = asString(item.id);
    const text = asString(item.text);
    const criteriaCount =
      typeof item.criteriaCount === 'number'
        ? item.criteriaCount
        : Array.isArray(item.acceptanceCriteria)
          ? item.acceptanceCriteria.length
          : 0;
    if (id || text) {
      out.push({ id: id || 'REQ', text, criteriaCount });
    }
  }
  return out;
}

function parseTickets(value: unknown): TicketSummary[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: TicketSummary[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const id = asString(item.id);
    const title = asString(item.title);
    if (!id && !title) {
      continue;
    }
    out.push({
      id: id || 'TKT',
      title,
      discipline: asString(item.discipline, 'general'),
      ownedPaths: asStringArray(item.ownedPaths),
      requirementIds: asStringArray(item.requirementIds),
      status: typeof item.status === 'string' ? item.status : undefined
    });
  }
  return out;
}

function renderProposal(app: App, root: HTMLElement, data: Record<string, unknown>): void {
  clear(root);

  const revision = typeof data.revision === 'number' ? data.revision : undefined;
  const phase = asString(data.phase, 'AWAITING_APPROVAL');
  const proposalHash = asString(data.proposalHash);
  const workflowMode = asString(data.workflowMode, 'full');
  const reviewTopology = asString(data.reviewTopology, 'dual_parallel');
  const ticketQaMode = asString(data.ticketQaMode, 'required_multi_ticket');
  const scopeSummary = asString(data.scopeSummary, 'Proposal ready for review.');
  const exclusions = asStringArray(data.exclusions);
  const risks = asStringArray(data.risks);
  const requirements = parseRequirements(data.requirements);
  const tickets = parseTickets(data.tickets);
  const preview = isRecord(data.preview) ? data.preview : undefined;
  const previewLocation = preview ? asString(preview.location) : '';
  const previewVerificationMode = asString(data.previewVerificationMode, preview ? asString(preview.verificationMode) : '');
  const previewVerificationNote = asString(data.previewVerificationNote, preview ? asString(preview.verificationNote) : '');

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

  const hero = el('section', 'sn-card sn-hero sn-hero-open');
  const titleGroup = el('div', 'sn-title-group');
  titleGroup.append(
    el('div', 'sn-eyebrow', 'Secondnature · Proposal Gate'),
    el('h1', 'sn-title', revision !== undefined ? `Proposal Revision ${revision}` : 'Proposal Ready for Review'),
    el('p', 'sn-subtitle', scopeSummary)
  );

  const badges = el('div', 'sn-badges');
  badges.appendChild(badge(phase, phase === 'AWAITING_APPROVAL' ? 'warn' : 'info'));
  if (proposalHash) {
    badges.appendChild(badge(`#${shortHash(proposalHash)}`, 'neutral'));
  }
  badges.appendChild(badge(workflowMode === 'focused' ? 'Focused' : 'Full', 'info'));
  badges.appendChild(badge(reviewTopology, 'neutral'));
  badges.appendChild(badge(ticketQaMode === 'optional_single_ticket' ? 'QA optional (1 ticket)' : 'QA required', 'neutral'));

  hero.append(titleGroup, badges);
  root.appendChild(hero);

  if (preview) {
    const previewCard = el('section', 'sn-card');
    const headerRow = el('div', 'sn-row');
    headerRow.appendChild(el('h2', 'sn-section-title', 'Isolated Preview'));
    const previewBadges = el('div', 'sn-badges');
    const kindLabel = asString(preview.kind) === 'interactive_ui' ? 'Interactive UI' : 'Non-visual demo';
    previewBadges.appendChild(badge(kindLabel, 'info'));
    if (previewVerificationMode) {
      previewBadges.appendChild(
        badge(
          previewVerificationMode,
          previewVerificationMode.includes('metadata_only') ? 'warn' : 'success'
        )
      );
    }
    previewBadges.appendChild(
      badge(preview.simulationsLabeled ? 'Simulations labeled' : 'Simulations unlabeled', preview.simulationsLabeled ? 'success' : 'warn')
    );
    previewBadges.appendChild(
      badge(preview.isolatedFromProduction ? 'Isolated' : 'Not isolated', preview.isolatedFromProduction ? 'success' : 'danger')
    );
    headerRow.appendChild(previewBadges);
    previewCard.appendChild(headerRow);

    previewCard.appendChild(el('p', 'sn-muted', asString(preview.summary, 'Preview details recorded.')));

    const journeys = asStringArray(preview.journeys);
    if (journeys.length > 0) {
      const journeyList = el('ul', 'sn-bullets');
      for (const j of journeys) {
        journeyList.appendChild(el('li', undefined, j));
      }
      previewCard.appendChild(journeyList);
    }

    if (previewLocation) {
      const locRow = el('div', 'sn-row');
      locRow.style.marginTop = '10px';
      const locText = el('span', 'sn-mono', previewLocation);
      locRow.appendChild(locText);

      if (/^https?:\/\//i.test(previewLocation)) {
        const openBtn = el('button', 'sn-btn', 'Open Preview');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => {
          void tryOpenInAuxPane(app, 'browserView', previewLocation, setStatus);
        });
        locRow.appendChild(openBtn);
      } else {
        const fileUri = toFileUri(previewLocation);
        if (fileUri) {
          const openBtn = el('button', 'sn-btn', 'Open Preview');
          openBtn.type = 'button';
          openBtn.addEventListener('click', () => {
            void tryOpenInAuxPane(app, 'fileView', fileUri, setStatus);
          });
          locRow.appendChild(openBtn);
        }
      }
      previewCard.appendChild(locRow);
    }

    if (previewVerificationNote) {
      previewCard.appendChild(el('p', 'sn-muted', previewVerificationNote));
    }

    root.appendChild(previewCard);
  }

  const midGrid = el('div', 'sn-grid-2');

  const reqCard = el('section', 'sn-card');
  reqCard.appendChild(el('h2', 'sn-section-title', `Active Requirements (${requirements.length})`));
  if (requirements.length === 0) {
    reqCard.appendChild(el('p', 'sn-empty', 'No requirements attached to this payload.'));
  } else {
    const reqList = el('ul', 'sn-list');
    for (const req of requirements) {
      const item = el('li', 'sn-list-item');
      const top = el('div', 'sn-row');
      top.appendChild(badge(req.id, 'info'));
      top.appendChild(el('span', 'sn-muted', `${req.criteriaCount} check${req.criteriaCount === 1 ? '' : 's'}`));
      item.append(top, el('div', undefined, req.text));
      reqList.appendChild(item);
    }
    reqCard.appendChild(reqList);
  }

  const ticketCard = el('section', 'sn-card');
  ticketCard.appendChild(el('h2', 'sn-section-title', `Planned Tickets (${tickets.length})`));
  if (tickets.length === 0) {
    ticketCard.appendChild(el('p', 'sn-empty', 'No tickets attached to this payload.'));
  } else {
    const tList = el('ul', 'sn-list');
    for (const t of tickets) {
      const item = el('li', 'sn-list-item');
      const top = el('div', 'sn-row');
      const left = el('div', 'sn-badges');
      left.append(badge(t.id, 'neutral'), badge(t.discipline, 'info'));
      if (t.status) {
        left.appendChild(badge(t.status, 'neutral'));
      }
      top.appendChild(left);
      item.append(top, el('strong', undefined, t.title));
      if (t.ownedPaths.length > 0) {
        item.appendChild(el('div', 'sn-mono sn-muted', t.ownedPaths.join(', ')));
      }
      tList.appendChild(item);
    }
    ticketCard.appendChild(tList);
  }

  midGrid.append(reqCard, ticketCard);
  root.appendChild(midGrid);

  const lowerGrid = el('div', 'sn-grid-2');

  const exclCard = el('section', 'sn-card');
  exclCard.appendChild(el('h2', 'sn-section-title', `Exclusions (${exclusions.length})`));
  if (exclusions.length === 0) {
    exclCard.appendChild(el('p', 'sn-empty', 'None listed.'));
  } else {
    const list = el('ul', 'sn-bullets');
    for (const entry of exclusions) {
      list.appendChild(el('li', undefined, entry));
    }
    exclCard.appendChild(list);
  }

  const riskCard = el('section', 'sn-card');
  riskCard.appendChild(el('h2', 'sn-section-title', `Known Risks (${risks.length})`));
  if (risks.length === 0) {
    riskCard.appendChild(el('p', 'sn-empty', 'None listed.'));
  } else {
    const list = el('ul', 'sn-bullets');
    for (const entry of risks) {
      list.appendChild(el('li', undefined, entry));
    }
    riskCard.appendChild(list);
  }

  lowerGrid.append(exclCard, riskCard);
  root.appendChild(lowerGrid);

  const canMessage = Boolean(app.getHostCapabilities()?.message);
  if (canMessage) {
    const actionCard = el('section', 'sn-card');
    actionCard.appendChild(el('h2', 'sn-section-title', 'Decision'));
    actionCard.appendChild(
      el(
        'p',
        'sn-muted',
        'Approval sends a message to this conversation so the orchestrator verifies the exact proposal hash before writing project code. If your host marks app messages as untrusted input, confirm once in chat.'
      )
    );

    const actions = el('div', 'sn-actions');
    const approveBtn = el('button', 'sn-btn sn-btn-primary', 'Approve Proposal');
    approveBtn.type = 'button';
    const requestBtn = el('button', 'sn-btn', 'Request Changes');
    requestBtn.type = 'button';

    const feedbackWrap = el('div', 'sn-hidden');
    feedbackWrap.style.marginTop = '10px';
    feedbackWrap.style.display = 'none';
    feedbackWrap.style.flexDirection = 'column';
    feedbackWrap.style.gap = '8px';

    const textarea = el('textarea', 'sn-textarea');
    textarea.placeholder = 'Describe what should change before approval...';
    textarea.setAttribute('aria-label', 'Requested proposal changes');

    const submitChangesBtn = el('button', 'sn-btn sn-btn-primary', 'Send Change Request');
    submitChangesBtn.type = 'button';
    const cancelChangesBtn = el('button', 'sn-btn', 'Cancel');
    cancelChangesBtn.type = 'button';
    const changeActions = el('div', 'sn-actions');
    changeActions.append(submitChangesBtn, cancelChangesBtn);
    feedbackWrap.append(textarea, changeActions);

    approveBtn.addEventListener('click', () => {
      approveBtn.disabled = true;
      requestBtn.disabled = true;
      const revText = revision !== undefined ? `revision ${revision}` : 'the current revision';
      const hashText = proposalHash ? ` (${shortHash(proposalHash)})` : '';
      void app
        .sendMessage({
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Approved proposal ${revText}${hashText}. Please verify the proposal hash and proceed with implementation.`
            }
          ]
        })
        .then((res) => {
          if (res.isError) {
            setStatus('Host declined sending the approval message. Reply in chat to approve.', 'error');
            approveBtn.disabled = false;
            requestBtn.disabled = false;
            return;
          }
          setStatus(
            'Approval message sent. If your host marks app messages as untrusted input, confirm once in chat.',
            'success'
          );
        })
        .catch(() => {
          setStatus('Could not send approval message. Reply in chat to approve.', 'error');
          approveBtn.disabled = false;
          requestBtn.disabled = false;
        });
    });

    requestBtn.addEventListener('click', () => {
      const hidden = feedbackWrap.style.display === 'none';
      feedbackWrap.style.display = hidden ? 'flex' : 'none';
      feedbackWrap.className = hidden ? '' : 'sn-hidden';
      if (hidden) {
        textarea.focus();
      }
    });

    cancelChangesBtn.addEventListener('click', () => {
      feedbackWrap.style.display = 'none';
      feedbackWrap.className = 'sn-hidden';
    });

    submitChangesBtn.addEventListener('click', () => {
      const note = textarea.value.trim();
      if (!note) {
        setStatus('Enter the changes you want before sending.', 'error');
        textarea.focus();
        return;
      }
      submitChangesBtn.disabled = true;
      const revText = revision !== undefined ? `revision ${revision}` : 'the current proposal';
      void app
        .sendMessage({
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Please revise proposal ${revText} before I approve: ${note}`
            }
          ]
        })
        .then((res) => {
          if (res.isError) {
            setStatus('Host declined sending the change request. Reply in chat instead.', 'error');
            submitChangesBtn.disabled = false;
            return;
          }
          setStatus('Change request sent to the conversation.', 'success');
          feedbackWrap.style.display = 'none';
          feedbackWrap.className = 'sn-hidden';
        })
        .catch(() => {
          setStatus('Could not send change request. Reply in chat instead.', 'error');
          submitChangesBtn.disabled = false;
        });
    });

    actions.append(approveBtn, requestBtn);
    actionCard.append(actions, feedbackWrap);
    root.appendChild(actionCard);
  }

  root.appendChild(statusBar);
}

declare const __SECONDNATURE_APP_VERSION__: string;

const root = document.getElementById('app');
if (root) {
  const app = new App({ name: 'secondnature-proposal-review', version: __SECONDNATURE_APP_VERSION__ }, {});
  renderStateCard(root, 'Secondnature · Proposal Gate', 'Loading proposal', 'Waiting for proposal details from the host.');
  initHostStyling(app);

  app.ontoolinput = () => {
    renderStateCard(root, 'Secondnature · Proposal Gate', 'Preparing proposal', 'Locking revision and preview metadata.');
  };

  app.ontoolcancelled = () => {
    renderStateCard(root, 'Secondnature · Proposal Gate', 'Proposal cancelled', 'The tool call was cancelled before completing.', 'warn');
  };

  app.ontoolresult = (result) => {
    const raw = result as unknown as Record<string, unknown>;
    if (raw.isError) {
      renderStateCard(root, 'Secondnature · Proposal Gate', 'Proposal error', extractErrorMessage(raw), 'danger');
      return;
    }
    const payload = extractStructuredPayload(raw);
    if (!payload) {
      renderStateCard(root, 'Secondnature · Proposal Gate', 'Unavailable', 'No structured proposal payload was received.', 'warn');
      return;
    }
    renderProposal(app, root, payload);
  };

  void app.connect().then(() => {
    finishHostStyling(app);
  }).catch(() => {
    renderStateCard(root, 'Secondnature · Proposal Gate', 'Connection failed', 'Unable to connect to the host UI bridge.', 'danger');
  });
}
