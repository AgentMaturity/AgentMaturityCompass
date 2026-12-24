const CACHE_NAME = "amc-console-v59";
importScripts("./look/noticeWorker.js");

function scopeBasePath() {
  const scope = new URL(self.registration.scope);
  const clean = scope.pathname.endsWith("/") ? scope.pathname.slice(0, -1) : scope.pathname;
  return clean || "/console";
}

function assetPath(path) {
  const clean = path.startsWith("/") ? path.slice(1) : path;
  return `${scopeBasePath()}/${clean}`;
}

function staticAssets() {
  return [
    assetPath(""),
    assetPath("home"),
    assetPath("example"),
    assetPath("assets/example.js"),
    assetPath("assets/example/clinic.js"),
    assetPath("assets/example/facts.js"),
    assetPath("assets/look/example.css"),
    assetPath("advisories"),
    assetPath("assets/benchCompare.js"),
    assetPath("assets/benchPortfolio.js"),
    assetPath("assets/benchRegistry.js"),
    assetPath("assets/components/actionCard.js"),
    assetPath("assets/components/benchPercentileTable.js"),
    assetPath("assets/components/benchWarnings.js"),
    assetPath("assets/components/equalizerSliders.js"),
    assetPath("assets/components/gapTable.js"),
    assetPath("assets/components/handholdingSteps.js"),
    assetPath("assets/components/planTimeline.js"),
    assetPath("assets/components/simBandChart.js"),
    assetPath("assets/equalizer.js"),
    assetPath("assets/evolve.js"),
    assetPath("assets/experimentComparisonUpload.js"),
    assetPath("assets/harness.js"),
    assetPath("assets/mechanic.js"),
    assetPath("assets/monitoring.js"),
    assetPath("assets/operator.js"),
    assetPath("assets/reviewTimer.js"),
    assetPath("assets/rewind.js"),
    assetPath("assets/simulator.js"),
    assetPath("assets/upgradeWizard.js"),
    assetPath("assets/validation.js"),
    assetPath("assuranceCert"),
    assetPath("assuranceRun"),
    assetPath("auditRequests"),
    assetPath("benchCompare"),
    assetPath("benchPortfolio"),
    assetPath("benchRegistry"),
    assetPath("commitments-org"),
    assetPath("compare"),
    assetPath("compass"),
    assetPath("contextGraph"),
    assetPath("diagnosticView"),
    assetPath("evidenceDrilldown"),
    assetPath("evolve"),
    assetPath("experiments"),
    assetPath("forecast"),
    assetPath("forecastAgent"),
    assetPath("forecastNode"),
    assetPath("harness"),
    assetPath("mechanic"),
    assetPath("monitoring"),
    assetPath("operator-inbox"),
    assetPath("operator-plan"),
    assetPath("org"),
    assetPath("outcomes"),
    assetPath("passport"),
    assetPath("plugins"),
    assetPath("portfolioForecast"),
    assetPath("review-packet"),
    assetPath("rewind"),
    assetPath("score.html"),
    assetPath("simulator"),
    assetPath("systemic"),
    assetPath("upgradeWizard"),
    assetPath("validation"),
    assetPath("value"),
    assetPath("valueAgent"),
    assetPath("valueKpis"),
    assetPath("chat"),
    assetPath("integrations"),
    assetPath("connect"),
    assetPath("assets/integrations.js"),
    assetPath("assets/connect.js"),
    assetPath("assets/look/connections.css"),
    assetPath("assets/look/connect.css"),
    assetPath("assets/connections/actions.js"),
    assetPath("assets/connections/change.js"),
    assetPath("assets/connections/review.js"),
    assetPath("assets/connections/ai.js"),
    assetPath("assets/connections/art.js"),
    assetPath("assets/connections/board.js"),
    assetPath("assets/connections/data.js"),
    assetPath("assets/connections/facts.js"),
    assetPath("assets/connections/messages.js"),
    assetPath("assets/connections/parts.js"),
    assetPath("assets/connections/plug.js"),
    assetPath("assets/connections/view.js"),
    assetPath("native-tasks"),
    assetPath("a4"),
    assetPath("a4Project"),
    assetPath("login"),
    assetPath("agent"),
    assetPath("agent-rules"),
    assetPath("agent-runs"),
    assetPath("tune"),
    assetPath("stop-all"),
    assetPath("incident"),
    assetPath("assets/agent-rules.js"),
    assetPath("assets/agent-runs.js"),
    assetPath("assets/tune.js"),
    assetPath("assets/stop-all.js"),
    assetPath("assets/incident.js"),
    assetPath("assets/look/run.css"),
    assetPath("assets/run/agent.js"),
    assetPath("assets/run/common.js"),
    assetPath("assets/run/day.js"),
    assetPath("assets/run/facts.js"),
    assetPath("assets/run/incident.js"),
    assetPath("assets/run/rules.js"),
    assetPath("assets/run/runs.js"),
    assetPath("assets/run/stop.js"),
    assetPath("assets/run/stopFacts.js"),
    assetPath("assets/run/trials.js"),
    assetPath("assets/run/tune.js"),
    assetPath("evidence"),
    assetPath("auditBinder"),
    assetPath("fleet"),
    assetPath("runtime"),
    assetPath("firewall"),
    assetPath("equalizer"),
    assetPath("governor"),
    assetPath("toolhub"),
    assetPath("approvals"),
    assetPath("memory"),
    assetPath("users"),
    assetPath("leases"),
    assetPath("settings"),
    assetPath("assets/workspaceControls.js"),
    assetPath("budgets"),
    assetPath("drift"),
    assetPath("benchmarks"),
    assetPath("workorders"),
    assetPath("transparency"),
    assetPath("policypacks"),
    assetPath("northstar"),
    assetPath("assets/app.js"),
    assetPath("assets/api.js"),
    assetPath("assets/choices.js"),
    assetPath("assets/plainError.js"),
    assetPath("assets/consoleRefresh.js"),
    assetPath("assets/actionFeedback.js"),
    assetPath("assets/shell.js"),
    assetPath("assets/ownerNotices.js"),
    assetPath("assets/iconSet.js"),
    assetPath("assets/pageTiers.js"),
    assetPath("assets/pageKit.js"),
    assetPath("assets/homeView.js"),
    assetPath("assets/dailyView.js"),
    assetPath("assets/pageTransition.js"),
    assetPath("assets/startCode.js"),
    assetPath("assets/ownerCheck.js"),
    assetPath("assets/login.js"),
    assetPath("assets/login/facts.js"),
    assetPath("assets/login/view.js"),
    assetPath("assets/login/actions.js"),
    assetPath("assets/look/login.css"),
    assetPath("assets/look/stops.js"),
    assetPath("assets/look/parts/start.js"),
    assetPath("assets/look/parts/start.css"),
    assetPath("assets/look/parts/account.js"),
    assetPath("assets/look/parts/seal.js"),
    assetPath("assets/look/parts/seal.css"),
    assetPath("assets/loginView.js"),
    assetPath("assets/welcomeGuide.js"),
    assetPath("assets/focusableScroll.js"),
    assetPath("assets/industryPackView.js"),
    assetPath("compliance"),
    assetPath("assets/complianceEvidence.js"),
    assetPath("assets/complianceEvidence.css"),
    assetPath("assets/ops.js"),
    assetPath("assets/advisories.js"),
    assetPath("assets/assurance.js"),
    assetPath("assets/assuranceCert.js"),
    assetPath("assets/assuranceRun.js"),
    assetPath("assets/audit.js"),
    assetPath("assets/auditBinder.js"),
    assetPath("assets/auditRequests.js"),
    assetPath("assets/benchmarks.js"),
    assetPath("assets/compass.js"),
    assetPath("assets/components/advisoryCard.js"),
    assetPath("assets/components/badgeChip.js"),
    assetPath("assets/components/benchCard.js"),
    assetPath("assets/components/benchPublishFlow.js"),
    assetPath("assets/components/binderVerifyPanel.js"),
    assetPath("assets/components/cgxViewer.js"),
    assetPath("assets/components/chartBand.js"),
    assetPath("assets/components/chartMini.js"),
    assetPath("assets/components/controlFamilyCard.js"),
    assetPath("assets/components/controlStatusChip.js"),
    assetPath("assets/components/etaCard.js"),
    assetPath("assets/components/evidenceChip.js"),
    assetPath("assets/components/findingCard.js"),
    assetPath("assets/components/indicatorList.js"),
    assetPath("assets/components/kpiCard.js"),
    assetPath("assets/components/passportCard.js"),
    assetPath("assets/components/pluginDetail.js"),
    assetPath("assets/components/pluginDiff.js"),
    assetPath("assets/components/pluginTable.js"),
    assetPath("assets/components/questionCard.js"),
    assetPath("assets/components/registryManager.js"),
    assetPath("assets/components/requestCard.js"),
    assetPath("assets/components/schemaViewer.js"),
    assetPath("assets/components/scoreGauge.js"),
    assetPath("assets/components/valueEvidenceBanner.js"),
    assetPath("assets/components/valueTile.js"),
    assetPath("assets/components/valueTrendChart.js"),
    assetPath("assets/components/verifyPanel.js"),
    assetPath("assets/components/waiverBanner.js"),
    assetPath("assets/contextGraph.js"),
    assetPath("assets/diagnosticView.js"),
    assetPath("assets/driftSetup.js"),
    assetPath("assets/driftView.js"),
    assetPath("assets/evidenceDrilldown.js"),
    assetPath("assets/experimentComparison.js"),
    assetPath("assets/forecast.js"),
    assetPath("assets/hostModeActions.js"),
    assetPath("assets/hostPortfolio.js"),
    assetPath("assets/leaseControls.js"),
    assetPath("assets/liveRunCounts.js"),
    assetPath("assets/look/tool.css"),
    assetPath("assets/look/tool.js"),
    assetPath("assets/nativeTaskSteer.js"),
    assetPath("assets/neutralImportReview.js"),
    assetPath("assets/passport.js"),
    assetPath("assets/portfolioForecast.js"),
    assetPath("assets/runtimeRates.js"),
    assetPath("assets/signatures.js"),
    assetPath("assets/standard.js"),
    assetPath("assets/trust.js"),
    assetPath("assets/value.js"),
    assetPath("assets/valueAgent.js"),
    assetPath("assets/valueKpis.js"),
    assetPath("assurance"),
    assetPath("audit"),
    assetPath("industrypacks"),
    assetPath("ops"),
    assetPath("signatures"),
    assetPath("standard"),
    assetPath("trust"),
    assetPath("assets/components/claimBadge.js"),
    assetPath("assets/a4Start.js"),
    assetPath("assets/a4Finder.js"),
    assetPath("assets/a4ProjectTools.js"),
    assetPath("assets/a4Assessment.js"),
    assetPath("assets/a4Practice.js"),
    assetPath("assets/a4Workspace.css"),
    assetPath("assets/a4Examples.js"),
    assetPath("assets/a4TrialChecks.js"),
    assetPath("assets/a4Retest.js"),
    assetPath("assets/a4Html.js"),
    assetPath("assets/a4RecordHint.js"),
    assetPath("assets/a4InputIds.js"),
    assetPath("assets/a4LocalChecks.js"),
    assetPath("assets/a4Journey.js"),
    assetPath("assets/a4Pack.js"),
    assetPath("assets/a4Questions.js"),
    assetPath("assets/nativeTasks.js"),
    assetPath("assets/agentSessions.js"),
    assetPath("assets/approvals/actions.js"),
    assetPath("assets/approvals/call.js"),
    assetPath("assets/approvals/decision.js"),
    assetPath("assets/approvals/facts.js"),
    assetPath("assets/approvals/gate.js"),
    assetPath("assets/approvals/list.js"),
    assetPath("assets/approvals/memory.js"),
    assetPath("assets/approvals/page.js"),
    assetPath("assets/approvals/read.js"),
    assetPath("assets/approvals/refusals.js"),
    assetPath("assets/actionErrors.js"),
    assetPath("assets/approvals.js"),
    assetPath("assets/approvalSign.js"),
    assetPath("assets/a4Approvals.js"),
    assetPath("assets/memory.js"),
    assetPath("assets/look/approvals.css"),
    assetPath("assets/approvalCallView.js"),
    assetPath("assets/governorOutcomes.js"),
    assetPath("assets/nativeTasksView.js"),
    assetPath("assets/nativeTaskSubmission.js"),
    assetPath("assets/motion.css"),
    assetPath("assets/tokens.css"),
    assetPath("assets/nativeTasks.css"),
    assetPath("assets/charts.js"),
    assetPath("assets/northstar.js"),
    assetPath("assets/components/promptViewer.js"),
    assetPath("assets/components/promptStatusChip.js"),
    assetPath("assets/components/promptDiffViewer.js"),
    assetPath("assets/qr.js"),
    assetPath("assets/look/base.css"),
    assetPath("assets/look/boxes.css"),
    assetPath("assets/look/chat.css"),
    assetPath("assets/look/frame.css"),
    assetPath("assets/look/tokens.css"),
    assetPath("assets/look/make.css"),
    assetPath("assets/look/make-plan.css"),
    assetPath("assets/look/make-cards.css"),
    assetPath("assets/look/make-try.css"),
    assetPath("assets/look/parts/answer.css"),
    assetPath("assets/look/parts/bar.css"),
    assetPath("assets/look/parts/pop.css"),
    assetPath("assets/look/parts/ways.css"),
    assetPath("assets/look/boxes.js"),
    assetPath("assets/look/find.js"),
    assetPath("assets/look/findMore.js"),
    assetPath("assets/look/frame.js"),
    assetPath("assets/look/html.js"),
    assetPath("assets/look/icons.js"),
    assetPath("assets/look/keys.js"),
    assetPath("assets/look/kit.js"),
    assetPath("assets/look/light.js"),
    assetPath("assets/look/menus.js"),
    assetPath("assets/look/notices.js"),
    assetPath("assets/look/noticeWorker.js"),
    assetPath("assets/look/places.js"),
    assetPath("assets/look/words.js"),
    assetPath("assets/look/parts/liveSlot.js"),
    assetPath("assets/look/parts/ways.js"),
    assetPath("assets/look/parts/waysView.js"),
    assetPath("assets/look/fonts/jbmono-latin.woff2"),
    assetPath("assets/chat.js"),
    assetPath("assets/make.js"),
    assetPath("assets/make/answers.js"),
    assetPath("assets/make/box.js"),
    assetPath("assets/make/brief.js"),
    assetPath("assets/make/chatBrief.js"),
    assetPath("assets/make/briefView.js"),
    assetPath("assets/make/partQuestions.js"),
    assetPath("assets/make/part.js"),
    assetPath("assets/make/partView.js"),
    assetPath("assets/make/needs.js"),
    assetPath("assets/make/pics.js"),
    assetPath("assets/make/plan.js"),
    assetPath("assets/make/switchBox.js"),
    assetPath("assets/make/switchOn.js"),
    assetPath("assets/make/switchView.js"),
    assetPath("assets/look/parts/aiRules.js"),
    assetPath("assets/look/parts/switchOn.css"),
    assetPath("assets/make/planWords.js"),
    assetPath("assets/make/release.js"),
    assetPath("assets/make/words.js"),
    assetPath("assets/chat/admission.js"),
    assetPath("assets/chat/poll.js"),
    assetPath("assets/chat/record.js"),
    assetPath("assets/chat/requests.js"),
    assetPath("assets/chat/setup.js"),
    assetPath("assets/chat/steer.js"),
    assetPath("assets/chat/taskAddress.js"),
    assetPath("assets/chat/workFacts.js"),
    assetPath("assets/chat/workView.js"),
    assetPath("assets/look/work.css"),
    assetPath("assets/taskRedirect.js"),
    assetPath("assets/chat/ais.js"),
    assetPath("assets/chat/answers.js"),
    assetPath("assets/chat/ask.js"),
    assetPath("assets/chat/sources.js"),
    assetPath("assets/chat/bar.js"),
    assetPath("assets/chat/connect.js"),
    assetPath("assets/chat/fails.js"),
    assetPath("assets/chat/flow.js"),
    assetPath("assets/chat/help.js"),
    assetPath("assets/chat/list.js"),
    assetPath("assets/chat/live.js"),
    assetPath("assets/chat/menus.js"),
    assetPath("assets/chat/program.js"),
    assetPath("assets/chat/programView.js"),
    assetPath("assets/chat/send.js"),
    assetPath("assets/chat/server.js"),
    assetPath("assets/chat/talk.js"),
    assetPath("assets/chat/tune.js"),
    assetPath("assets/chat/turns.js"),
    assetPath("assets/chat/two.js"),
    assetPath("about-you"),
    assetPath("skills"),
    assetPath("bring"),
    assetPath("assets/aboutYou.js"),
    assetPath("assets/bring.js"),
    assetPath("assets/bring/actions.js"),
    assetPath("assets/bring/facts.js"),
    assetPath("assets/bring/view.js"),
    assetPath("assets/look/bring.css"),
    assetPath("assets/look/skills.css"),
    assetPath("assets/look/you.css"),
    assetPath("assets/mine/actions.js"),
    assetPath("assets/mine/common.js"),
    assetPath("assets/mine/facts.js"),
    assetPath("assets/mine/view.js"),
    assetPath("assets/skillForm.js"),
    assetPath("assets/keptSkill.js"),
    assetPath("assets/skills/actions.js"),
    assetPath("assets/skills/draft.js"),
    assetPath("assets/skills/facts.js"),
    assetPath("assets/skills/view.js"),
    assetPath("assets/skillsPage.js"),
    assetPath("profile"),
    assetPath("house-rules"),
    assetPath("toolbox"),
    assetPath("assets/look/self.css"),
    assetPath("assets/look/settings.css"),
    assetPath("assets/look/parts/rows.css"),
    assetPath("assets/look/parts/table.js"),
    assetPath("assets/look/parts/table.css"),
    assetPath("assets/hpKit.js"),
    assetPath("assets/toolboxPages.js"),
    assetPath("assets/profile.js"),
    assetPath("assets/profile/facts.js"),
    assetPath("assets/profile/view.js"),
    assetPath("assets/preferences.js"),
    assetPath("assets/preferences/change.js"),
    assetPath("assets/preferences/facts.js"),
    assetPath("assets/preferences/never.js"),
    assetPath("assets/preferences/parts.js"),
    assetPath("assets/preferences/parts/copies.js"),
    assetPath("assets/preferences/parts/here.js"),
    assetPath("assets/preferences/parts/note.js"),
    assetPath("assets/preferences/parts/notices.js"),
    assetPath("assets/preferences/parts/places.js"),
    assetPath("assets/preferences/rows.js"),
    assetPath("assets/preferences/view.js"),
    assetPath("assets/toolbox.js"),
    assetPath("assets/toolbox/facts.js"),
    assetPath("assets/toolbox/view.js"),
    assetPath("assets/people.js"),
    assetPath("assets/people/acts.js"),
    assetPath("assets/people/facts.js"),
    assetPath("assets/people/forms.js"),
    assetPath("assets/people/view.js"),
    assetPath("assets/houseRules.js"),
    assetPath("assets/houseRules/acts.js"),
    assetPath("assets/houseRules/facts.js"),
    assetPath("assets/houseRules/view.js"),
    assetPath("assets/self/facts.js"),
    assetPath("assets/self/signature.js"),
    assetPath("assets/self/parts.js"),
    assetPath("assets/self/policy.js"),
    assetPath("assets/self/reads.js"),
    assetPath("assets/agentPage.js"),
    assetPath("assets/agentPage/actions.js"),
    assetPath("assets/agentPage/facts.js"),
    assetPath("assets/agentPage/score.js"),
    assetPath("assets/agentPage/scoreActions.js"),
    assetPath("assets/agentPage/scoreFacts.js"),
    assetPath("assets/agentPage/view.js"),
    assetPath("assets/agents.js"),
    assetPath("assets/agents/actions.js"),
    assetPath("assets/agents/facts.js"),
    assetPath("assets/agents/view.js"),
    assetPath("assets/fleetInventory.js"),
    assetPath("assets/home.js"),
    assetPath("assets/a4Choices.js"),
    assetPath("assets/a4Outline.js"),
    assetPath("assets/a4Plain.js"),
    assetPath("assets/a4PlanStep.js"),
    assetPath("assets/a4SentenceHint.js"),
    assetPath("assets/a4Sync.js"),
    assetPath("assets/a4View.js"),
    assetPath("assets/a4Who.js"),
    assetPath("assets/components/evidenceRefList.js"),
    assetPath("assets/firstScore.js"),
    assetPath("assets/industrySearch.js"),
    assetPath("assets/home/actions.js"),
    assetPath("assets/home/common.js"),
    assetPath("assets/home/facts.js"),
    assetPath("assets/home/read.js"),
    assetPath("assets/home/routes.js"),
    assetPath("assets/home/view.js"),
    assetPath("assets/lifecycle.js"),
    assetPath("assets/look/agentPage.css"),
    assetPath("assets/look/agents.css"),
    assetPath("assets/look/home.css"),
    assetPath("assets/look/parts/agentHead.css"),
    assetPath("assets/look/parts/agentHead.js"),
    assetPath("assets/look/parts/dial.css"),
    assetPath("assets/look/parts/dial.js"),
    assetPath("assets/look/score.css"),
    assetPath("assets/presetProposal.js"),
    assetPath("assets/look/evidence.css"),
    assetPath("assets/look/record.css"),
    assetPath("assets/look/casefile.css"),
    assetPath("assets/look/parts/signs.js"),
    assetPath("assets/look/parts/strength.js"),
    assetPath("assets/look/parts/emptyMonth.js"),
    assetPath("assets/look/parts/facts.css"),
    assetPath("assets/look/parts/facts.js"),
    assetPath("assets/evidence.js"),
    assetPath("assets/evidence/ask.js"),
    assetPath("assets/evidence/folders.js"),
    assetPath("assets/evidence/list.js"),
    assetPath("assets/evidence/more.js"),
    assetPath("assets/evidence/record.js"),
    assetPath("assets/evidence/words.js"),
    assetPath("assets/caseFile.js"),
    assetPath("assets/caseFile/view.js"),
    assetPath("assets/caseFile/words.js"),
    assetPath("assets/styles.css"),
    assetPath("assets/manifest.json"),
    assetPath("assets/icons/compass.svg"),
    assetPath("assets/icons/icon-192.png"),
    assetPath("assets/icons/favicon-32.png")
  ];
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(staticAssets());
      try {
        const snapshotPath = assetPath("snapshot");
        const snapshot = await fetch(snapshotPath);
        if (snapshot.ok) {
          await cache.put(snapshotPath, snapshot.clone());
        }
      } catch {
        // Snapshot can be absent on first run.
      }
      await self.skipWaiting();
    })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then(async (keys) => {
      const stale = keys.filter((key) => key !== CACHE_NAME);
      await Promise.all(stale.map((key) => caches.delete(key)));
      await self.clients.claim();
      // An older worker answered the pages already open from its own cache (the 1.0 worker was cache-first), so they
      // run old scripts against this server and stay on "Authentication required". Reload them once, under this worker.
      if (stale.length > 0) {
        const windows = await self.clients.matchAll({ type: "window" });
        await Promise.all(windows.map((client) => client.navigate(client.url).catch(() => undefined)));
      }
    })
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") {
    return;
  }
  const url = new URL(req.url);
  const base = scopeBasePath();
  if (!url.pathname.startsWith(`${base}/`) && url.pathname !== base) {
    return;
  }

  const snapshotPath = assetPath("snapshot");

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then(async (response) => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(req, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          const fallback = await caches.match(assetPath("home"));
          return cached || fallback || new Response("offline", { status: 503 });
        })
    );
    return;
  }

  if (url.pathname === snapshotPath) {
    event.respondWith(
      fetch(req)
        .then(async (response) => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(snapshotPath, response.clone());
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(snapshotPath);
          return cached || new Response(JSON.stringify({ error: "offline snapshot unavailable" }), { status: 503 });
        })
    );
    return;
  }

  if (!url.pathname.includes("/assets/")) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then(async (response) => {
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(req, response.clone());
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(req) || await caches.match(url.pathname);
        return cached || new Response("offline", { status: 503 });
      })
  );
});
