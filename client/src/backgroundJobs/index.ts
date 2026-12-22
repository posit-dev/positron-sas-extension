// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Submit SAS programs as SAS Viya background jobs (#150), the way SAS Studio's
// Background Submit does: the job runs in its own compute server through the
// Job Execution service, keeps running when Positron closes, and leaves its
// log and listing on the server.
import {
  Disposable,
  ExtensionContext,
  LogOutputChannel,
  ProgressLocation,
  TextDocument,
  Uri,
  ViewColumn,
  commands,
  env,
  l10n,
  window,
  workspace,
} from "vscode";

import { profileConfig } from "../commands/profile";
import { bindUserDescription } from "../components/effectiveUserView";
import { GroupedTreeView } from "../components/groupedTree";
import { saveProgramOutput, warnNotSaved } from "../components/programOutput";
import { ViyaConnection } from "../viya/connection";
import { getActiveViyaEndpoint } from "../viya/endpoint";
import { ServiceAvailability, probeService } from "../viya/probe";
import { DefinitionStore } from "./DefinitionStore";
import { JobNode, JobsDataProvider } from "./JobsDataProvider";
import {
  AlreadyFinishedError,
  JobNotFoundError,
  JobsModel,
  StudioServiceMissingError,
} from "./JobsModel";
import { SasJobs } from "./SasJobs";
import type { SasJobNode } from "./SasJobsDataProvider";
import { ScheduleCommands } from "./ScheduleCommands";
import type { ScheduleNode } from "./SchedulesDataProvider";
import { SchedulesModel } from "./SchedulesModel";
import { ActiveJobsBackend, type JobsBackend } from "./backend";
import {
  HTML_RESULT_ARGUMENTS,
  codeFor,
  documentFor,
  htmlResults,
  keepResultsFor,
  resourceUriOf,
  selectionsOf,
} from "./code";
import { ComputeContextResolver } from "./computeContext";
import {
  API_MEDIA_TYPE,
  DEFINITIONS_AVAILABLE_CONTEXT_KEY,
  JOBS_AVAILABLE_CONTEXT_KEY,
  JOBS_VIEW_ID,
  JOB_DEFINITIONS_ROOT,
  JOB_EXECUTION_ROOT,
  REFRESH_INTERVAL_MS,
  SCHEDULER_ROOT,
  SCHEDULING_AVAILABLE_CONTEXT_KEY,
} from "./const";
import { JobLogDocuments } from "./jobLog";
import {
  BackgroundJobMessages,
  backgroundJobErrorMessage,
  jobErrorText,
} from "./messages";
import { jobOutput } from "./output";
import { ProcessJobsSource, UnavailableJobs } from "./process";
import type { ProcessJobs } from "./process/ProcessJobs";
import { durationDays } from "./process/model";
import { JobResults, jobTitle } from "./results";
import { isTerminal, outcomeOf } from "./state";
import type { ExecutionJob, JobDefinition } from "./types";
import { jobNameFor, languageTag } from "./utils";

/** How often jobs submitted in this window are checked while the view is hidden. */
const WATCH_INTERVAL_MS = 10_000;

export class BackgroundJobs implements Disposable {
  private readonly disposables: Disposable[] = [];
  private readonly viya: ViyaConnection;
  private readonly model: JobsModel;
  /** Jobs the extension runs as SAS processes, for other connection types. */
  private readonly processJobs: ProcessJobsSource;
  /** The jobs of the active profile: SAS Viya's, or process jobs. */
  private readonly active: ActiveJobsBackend;
  private readonly definitions: DefinitionStore;
  private readonly contexts: ComputeContextResolver;
  private readonly documents: JobLogDocuments;
  private readonly results: JobResults;
  /** The Jobs view: background jobs, SAS jobs and schedules as groups. */
  private readonly jobsView: GroupedTreeView;
  private readonly provider: JobsDataProvider;
  private readonly sasJobs: SasJobs;
  private readonly scheduleCommands: ScheduleCommands;
  private readonly schedulingAvailability: ServiceAvailability;
  private readonly jobsAvailability: ServiceAvailability;
  private readonly definitionsAvailability: ServiceAvailability;
  /** Jobs submitted in this window, to notify about when they end. */
  private readonly watched = new Map<string, JobsBackend>();
  /**
   * The saved program of each job submitted in this window, to write the
   * job's output beside it (#263), also after Run Again. Selections and
   * unsaved editors have none. The connection profile tells whose SAS Content
   * or SAS Server the program is in.
   */
  private readonly programs = new Map<string, { uri: Uri; profile: string }>();
  private readonly log: (message: string) => void;
  private watchTimer: ReturnType<typeof setInterval> | undefined;

  static register(context: ExtensionContext): BackgroundJobs {
    const jobs = new BackgroundJobs(context);
    context.subscriptions.push(jobs);
    return jobs;
  }

  private constructor(context: ExtensionContext) {
    const output: LogOutputChannel = window.createOutputChannel(
      "SAS Background Jobs",
      { log: true },
    );
    const log = (message: string) => output.info(message);
    this.log = log;
    this.viya = new ViyaConnection(log);
    const backend = {
      getConnection: () => this.viya.getConnection(),
      getCurrentUserId: () => this.viya.getCurrentUserId(),
    };
    const language = languageTag(env.language);
    this.model = new JobsModel(backend, language);
    this.processJobs = new ProcessJobsSource((jobs) => {
      jobs
        .prune(durationDays(keepResultsFor()))
        .catch((error) =>
          log(
            `Could not remove old background jobs: ${backgroundJobErrorMessage(error)}`,
          ),
        );
    });
    this.active = new ActiveJobsBackend(
      () => this.processJobs.get() ?? this.model,
    );
    const schedulesModel = new SchedulesModel(backend, language);
    this.definitions = new DefinitionStore(
      this.model,
      context.globalState,
      log,
    );
    this.contexts = new ComputeContextResolver(this.model, log);
    this.documents = new JobLogDocuments();
    this.results = new JobResults(this.active, this.documents, log);
    this.jobsView = new GroupedTreeView(JOBS_VIEW_ID, {
      canSelectMany: true,
      showCollapseAll: true,
    });
    // Background jobs work with every connection type; SAS jobs and schedules
    // need SAS Viya services, so their groups show only when the server has
    // them. With background jobs alone, the view lists them without a group.
    const backgroundGroup = this.jobsView.addSection<JobNode>({
      id: "background",
      label: BackgroundJobMessages.GroupBackgroundJobs,
      icon: "run-all",
      expanded: true,
      isAvailable: () => true,
    });
    const sasJobsGroup = this.jobsView.addSection<SasJobNode>({
      id: "sasJobs",
      label: BackgroundJobMessages.GroupSasJobs,
      icon: "file-code",
      isAvailable: () => this.definitionsAvailability?.isAvailable ?? false,
    });
    const schedulesGroup = this.jobsView.addSection<ScheduleNode>({
      id: "schedules",
      label: BackgroundJobMessages.GroupSchedules,
      icon: "calendar",
      isAvailable: () =>
        (this.definitionsAvailability?.isAvailable ?? false) &&
        (this.schedulingAvailability?.isAvailable ?? false),
    });
    this.provider = new JobsDataProvider(
      this.active,
      log,
      backgroundGroup,
      (job) => this.finished(job),
    );
    this.sasJobs = new SasJobs({
      view: sasJobsGroup,
      model: this.model,
      contexts: this.contexts,
      documents: this.documents,
      log,
      state: context.globalState,
      definitionsAvailable: () => this.definitionsAvailability.isAvailable,
      track: (job) => this.track(job),
    });
    this.scheduleCommands = new ScheduleCommands({
      view: schedulesGroup,
      jobs: this.model,
      schedules: schedulesModel,
      contexts: this.contexts,
      language,
      log,
      track: (job) => this.track(job),
    });

    const reset = (available: boolean) => {
      this.viya.reset();
      this.definitions.reset();
      this.contexts.reset();
      if (available) {
        this.provider.refresh();
        this.sasJobs.refresh();
        this.scheduleCommands.refresh();
      }
    };
    this.jobsAvailability = new ServiceAvailability(reset, log, {
      label: "SAS Job Execution",
      contextKey: JOBS_AVAILABLE_CONTEXT_KEY,
      probe: (endpoint, token) =>
        probeService(`${endpoint}${JOB_EXECUTION_ROOT}`, API_MEDIA_TYPE, token),
    });
    this.definitionsAvailability = new ServiceAvailability(
      (available) => {
        this.jobsView.refreshGroups();
        if (available) {
          this.sasJobs.refresh();
        }
      },
      log,
      {
        label: "SAS Job Definitions",
        contextKey: DEFINITIONS_AVAILABLE_CONTEXT_KEY,
        probe: (endpoint, token) =>
          probeService(
            `${endpoint}${JOB_DEFINITIONS_ROOT}`,
            API_MEDIA_TYPE,
            token,
          ),
      },
    );
    this.schedulingAvailability = new ServiceAvailability(
      (available) => {
        this.jobsView.refreshGroups();
        if (available) {
          this.scheduleCommands.refresh();
        }
      },
      log,
      {
        label: "SAS Scheduler",
        contextKey: SCHEDULING_AVAILABLE_CONTEXT_KEY,
        probe: (endpoint, token) =>
          probeService(`${endpoint}${SCHEDULER_ROOT}`, API_MEDIA_TYPE, token),
      },
    );

    const onNode =
      (action: (job: ExecutionJob) => unknown) => (node?: JobNode) =>
        node?.kind === "job" ? action(node.job) : undefined;

    this.disposables.push(
      output,
      { dispose: () => this.processJobs.dispose() },
      this.documents,
      this.results,
      this.provider,
      bindUserDescription(this.jobsView.treeView),
      this.jobsView,
      this.sasJobs,
      this.scheduleCommands,
      this.jobsAvailability,
      this.definitionsAvailability,
      this.schedulingAvailability,
      commands.registerCommand("SAS.flow.showCode", (flow?: unknown) =>
        this.showFlowCode(flow),
      ),
      // For the flow viewer, which shows the part of this code of one step.
      // Quiet: no message when there is no code, the viewer shows a button.
      commands.registerCommand(
        "SAS.flow.generatedCode",
        (flow?: unknown, quiet?: boolean) =>
          this.generatedFlowCode(flow, quiet === true),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.submitFlow",
        (flow?: unknown) => this.submitFlow(flow),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.submit",
        (resource?: unknown) => this.submit(resourceUriOf(resource)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.cancel",
        (node?: JobNode, nodes?: JobNode[]) =>
          this.cancel(selected(node, nodes)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.delete",
        (node?: JobNode, nodes?: JobNode[]) =>
          this.delete(selected(node, nodes)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.openLog",
        onNode((job) => this.results.openLog(job)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.openResults",
        onNode((job) => this.results.openResults(job)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.openAllResults",
        onNode((job) => this.results.pickFile(job)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.openFile",
        (node?: JobNode) =>
          node?.kind === "file"
            ? this.results.openFile(node.job, node.file)
            : undefined,
      ),
      commands.registerCommand(
        "SAS.backgroundJob.showCode",
        onNode((job) => this.showCode(job)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.runAgain",
        onNode((job) => this.runAgain(job)),
      ),
      commands.registerCommand(
        "SAS.backgroundJob.copyId",
        onNode((job) => env.clipboard.writeText(job.id)),
      ),
      commands.registerCommand("SAS.backgroundJobs.refresh", () =>
        this.provider.refresh(),
      ),
      // The Jobs view's own Refresh: every list in it.
      commands.registerCommand("SAS.jobs.refresh", () => {
        this.provider.refresh();
        this.sasJobs.refresh();
        this.scheduleCommands.refresh();
      }),
      commands.registerCommand("SAS.backgroundJobs.loadMore", () =>
        this.provider.loadMore(),
      ),
      commands.registerCommand("SAS.backgroundJobs.chooseComputeContext", () =>
        this.contexts.choose(),
      ),
      workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("SAS.backgroundJobs")) {
          this.contexts.reset();
        }
        // A SAS Viya profile's view refreshes once the service is probed.
        if (
          event.affectsConfiguration("SAS.connectionProfiles") &&
          this.processJobs.isActive()
        ) {
          this.provider.refresh();
        }
      }),
    );
  }

  // ---------------------------------------------------------------- submit

  private async submit(uri?: Uri): Promise<void> {
    const document = await documentFor(uri);
    if (!document) {
      return;
    }
    const processJobs = this.processJobs.get();
    if (processJobs) {
      await this.submitProcess(processJobs, document);
      return;
    }
    const endpoint = getActiveViyaEndpoint();
    if (!endpoint) {
      window.showWarningMessage(BackgroundJobMessages.NotViya);
      return;
    }
    if (!this.jobsAvailability.isAvailable) {
      window.showWarningMessage(BackgroundJobMessages.NotAvailable);
      return;
    }

    const selections = selectionsOf(document);
    const html = htmlResults();
    const code = codeFor(document, selections, html);
    if (!code.trim()) {
      window.showInformationMessage(BackgroundJobMessages.NothingToSubmit);
      return;
    }
    const name = jobNameFor({
      fileName: document.fileName,
      untitled: document.isUntitled,
      selection: selections.length > 0,
    });
    const contextName = await this.contexts.resolve(endpoint);
    if (!contextName) {
      return;
    }
    const description = l10n.t("Submitted from Positron: {path}", {
      path: document.isUntitled ? name : document.uri.fsPath,
    });

    try {
      const job = await window.withProgress(
        {
          location: ProgressLocation.Window,
          title: l10n.t(BackgroundJobMessages.Submitting, { name }),
        },
        async () => {
          const inline: JobDefinition = { name, type: "Compute", code };
          let definitionUri: string | undefined;
          // A whole program becomes a SAS job in SAS Content, reused and
          // updated on each submit. A selection runs once, without one.
          if (
            selections.length === 0 &&
            !document.isUntitled &&
            this.definitionsAvailability.isAvailable
          ) {
            try {
              const ensured = await this.definitions.ensure({
                endpoint,
                documentUri: document.uri.toString(),
                name,
                code,
                description,
              });
              definitionUri = ensured.uri;
            } catch (error) {
              const message = backgroundJobErrorMessage(error);
              window.showWarningMessage(
                l10n.t(BackgroundJobMessages.NotSaved, { name, message }),
              );
            }
          }
          return this.model.submit({
            name,
            description,
            definitionUri,
            definition: definitionUri ? undefined : inline,
            contextName,
            extraArguments: html ? HTML_RESULT_ARGUMENTS : undefined,
            expiresAfter: keepResultsFor(),
          });
        },
      );
      await this.track(
        job,
        undefined,
        selections.length === 0 && !document.isUntitled
          ? document.uri
          : undefined,
      );
    } catch (error) {
      window.showErrorMessage(
        l10n.t(BackgroundJobMessages.SubmitError, {
          name,
          message: backgroundJobErrorMessage(error),
        }),
      );
    }
  }

  /**
   * Run a SAS Studio flow (.flw) as a background job: the Studio Development
   * service turns the flow into SAS code, which runs as any program does.
   * `flow` is what the command gets from a SAS Content item, a SAS Server
   * item or the Explorer: a content item with a `vscUri`, or a Uri.
   */
  private async submitFlow(flow: unknown): Promise<void> {
    const uri = resourceUriOf(flow) ?? window.activeTextEditor?.document.uri;
    if (!uri) {
      return;
    }
    const endpoint = getActiveViyaEndpoint();
    if (!endpoint || this.processJobs.get()) {
      window.showWarningMessage(BackgroundJobMessages.FlowNeedsViya);
      return;
    }
    if (!this.jobsAvailability.isAvailable) {
      window.showWarningMessage(BackgroundJobMessages.NotAvailable);
      return;
    }
    const name = jobNameFor({ fileName: uri.path });
    const contextName = await this.contexts.resolve(endpoint);
    if (!contextName) {
      return;
    }
    const html = htmlResults();
    try {
      const job = await window.withProgress(
        {
          location: ProgressLocation.Window,
          title: l10n.t(BackgroundJobMessages.Submitting, { name }),
        },
        async () => {
          const generated = await this.flowCode(uri, name);
          // Wrapped like any program: ODS HTML5 and the SAS language setup.
          const code = codeFor(
            await workspace.openTextDocument({
              language: "sas",
              content: generated,
            }),
            [],
            html,
          );
          return this.model.submit({
            name,
            description: l10n.t("Submitted from Positron: {path}", {
              path: uri.path,
            }),
            definition: { name, type: "Compute", code },
            contextName,
            extraArguments: html ? HTML_RESULT_ARGUMENTS : undefined,
            expiresAfter: keepResultsFor(),
          });
        },
      );
      await this.track(job, undefined, uri);
    } catch (error) {
      window.showErrorMessage(
        l10n.t(BackgroundJobMessages.SubmitError, {
          name,
          message: backgroundJobErrorMessage(error),
        }),
      );
    }
  }

  /**
   * The SAS code the Studio Development service generates for the flow at
   * `uri`. An open editor's text counts, saved or not, so what you see is
   * what runs.
   */
  private async flowCode(uri: Uri, name: string): Promise<string> {
    const open = workspace.textDocuments.find(
      (d) => d.uri.toString() === uri.toString(),
    );
    const flowJson =
      open?.getText() ??
      new TextDecoder().decode(await workspace.fs.readFile(uri));
    let generated: string;
    try {
      generated = await this.model.generateFlowCode(flowJson);
    } catch (error) {
      throw error instanceof StudioServiceMissingError
        ? new Error(BackgroundJobMessages.FlowServiceMissing)
        : error;
    }
    if (!generated.trim()) {
      throw new Error(l10n.t(BackgroundJobMessages.FlowNoCode, { name }));
    }
    return generated;
  }

  /** Open the SAS code of a flow, as SAS Studio's Generated Code tab shows it. */
  /**
   * The SAS code SAS Studio would generate for a flow, or undefined after
   * telling the user why there is none. Also used by the flow viewer.
   */
  private async generatedFlowCode(
    flow: unknown,
    quiet = false,
  ): Promise<string | undefined> {
    const uri = resourceUriOf(flow) ?? window.activeTextEditor?.document.uri;
    if (!uri) {
      return undefined;
    }
    if (!getActiveViyaEndpoint() || this.processJobs.get()) {
      if (!quiet) {
        window.showWarningMessage(BackgroundJobMessages.FlowCodeNeedsViya);
      }
      return undefined;
    }
    const name = jobNameFor({ fileName: uri.path });
    try {
      return await window.withProgress(
        {
          location: ProgressLocation.Window,
          title: l10n.t(BackgroundJobMessages.GeneratingFlowCode, { name }),
        },
        () => this.flowCode(uri, name),
      );
    } catch (error) {
      if (!quiet) {
        window.showErrorMessage(
          l10n.t(BackgroundJobMessages.FlowCodeError, {
            name,
            message: backgroundJobErrorMessage(error),
          }),
        );
      }
      return undefined;
    }
  }

  private async showFlowCode(flow: unknown): Promise<void> {
    const code = await this.generatedFlowCode(flow);
    if (code !== undefined) {
      await window.showTextDocument(
        await workspace.openTextDocument({ language: "sas", content: code }),
        { viewColumn: ViewColumn.Beside, preview: false },
      );
    }
  }

  /** Submit a program as a SAS process of the active profile's. */
  private async submitProcess(
    jobs: ProcessJobs | UnavailableJobs,
    document: TextDocument,
  ): Promise<void> {
    if (jobs instanceof UnavailableJobs) {
      window.showWarningMessage(jobs.reason);
      return;
    }
    const selections = selectionsOf(document);
    const code = codeFor(document, selections);
    if (!code.trim()) {
      window.showInformationMessage(BackgroundJobMessages.NothingToSubmit);
      return;
    }
    const name = jobNameFor({
      fileName: document.fileName,
      untitled: document.isUntitled,
      selection: selections.length > 0,
    });
    const description = l10n.t("Submitted from Positron: {path}", {
      path: document.isUntitled ? name : document.uri.fsPath,
    });
    await this.submitProcessJob(
      jobs,
      name,
      description,
      code,
      selections.length === 0 && !document.isUntitled
        ? document.uri
        : undefined,
    );
  }

  private async submitProcessJob(
    jobs: ProcessJobs,
    name: string,
    description: string | undefined,
    code: string,
    program?: Uri,
  ): Promise<void> {
    try {
      const job = await window.withProgress(
        {
          location: ProgressLocation.Window,
          title: l10n.t(BackgroundJobMessages.Submitting, { name }),
        },
        () => jobs.submit({ title: name, description, code }),
      );
      await this.track(job, jobs, program);
    } catch (error) {
      window.showErrorMessage(
        l10n.t(BackgroundJobMessages.SubmitError, {
          name,
          message: backgroundJobErrorMessage(error),
        }),
      );
    }
  }

  /**
   * Show a run that just started in the Background Jobs view, follow it so
   * its end is announced, and say that it started. `backend` runs it.
   */
  async track(
    job: ExecutionJob,
    backend: JobsBackend = this.model,
    program?: Uri,
  ): Promise<void> {
    const name = jobTitle(job);
    this.provider.upsert(job);
    this.watch(job, backend);
    if (program) {
      this.programs.set(job.id, {
        uri: program,
        profile: profileConfig.getActiveProfile(),
      });
    }
    const choice = await window.showInformationMessage(
      l10n.t(BackgroundJobMessages.Submitted, { name }),
      BackgroundJobMessages.ShowJobs,
    );
    if (choice) {
      await commands.executeCommand(`${JOBS_VIEW_ID}.focus`);
      await this.provider.reveal(job.id);
    }
  }

  /**
   * Submit the same job again, with the same arguments: the parameter values
   * and the compute context of that run, which the server records on it.
   */
  private async runAgain(job: ExecutionJob): Promise<void> {
    const processJobs = this.processJobs.get();
    if (processJobs instanceof UnavailableJobs) {
      window.showWarningMessage(processJobs.reason);
      return;
    }
    if (processJobs) {
      await this.submitProcessJob(
        processJobs,
        jobTitle(job),
        job.jobRequest?.description,
        job.jobRequest?.jobDefinition?.code ?? "",
        this.programOfRun(job.id),
      );
      return;
    }
    const previous = { ...(job.jobRequest?.arguments ?? {}) };
    let contextName: string | undefined = previous._contextName;
    delete previous._contextName;
    if (!contextName) {
      const endpoint = getActiveViyaEndpoint();
      contextName = endpoint
        ? await this.contexts.resolve(endpoint)
        : undefined;
      if (!contextName) {
        return;
      }
    }
    const name = jobTitle(job);
    try {
      const definitionUri = job.jobRequest?.jobDefinitionUri;
      const again = await this.model.submit({
        name,
        description: job.jobRequest?.description,
        definitionUri,
        definition: definitionUri ? undefined : job.jobRequest?.jobDefinition,
        contextName,
        extraArguments: previous,
        expiresAfter: keepResultsFor(),
      });
      await this.track(again, undefined, this.programOfRun(job.id));
    } catch (error) {
      window.showErrorMessage(
        l10n.t(BackgroundJobMessages.SubmitError, {
          name,
          message: backgroundJobErrorMessage(error),
        }),
      );
    }
  }

  private async showCode(job: ExecutionJob): Promise<void> {
    const code = job.jobRequest?.jobDefinition?.code;
    if (code) {
      const document = await workspace.openTextDocument({
        language: "sas",
        content: code,
      });
      await window.showTextDocument(document, { preview: true });
    }
  }

  // ---------------------------------------------------------------- cancel, delete

  private async cancel(jobs: ExecutionJob[]): Promise<void> {
    for (const job of jobs.filter((j) => !isTerminal(j.state))) {
      const name = jobTitle(job);
      try {
        await window.withProgress(
          {
            location: ProgressLocation.Window,
            title: l10n.t(BackgroundJobMessages.Canceling, { name }),
          },
          () => this.active.cancel(job.id),
        );
      } catch (error) {
        if (error instanceof AlreadyFinishedError) {
          window.showInformationMessage(
            l10n.t(BackgroundJobMessages.AlreadyFinished, { name }),
          );
        } else if (!(error instanceof JobNotFoundError)) {
          window.showErrorMessage(
            l10n.t(BackgroundJobMessages.CancelError, {
              name,
              message: backgroundJobErrorMessage(error),
            }),
          );
          continue;
        }
      }
      await this.reload(job);
    }
  }

  private async delete(jobs: ExecutionJob[]): Promise<void> {
    if (!jobs.length) {
      return;
    }
    const prompt =
      jobs.length === 1
        ? l10n.t(BackgroundJobMessages.DeleteConfirm, {
            name: jobTitle(jobs[0]),
          })
        : l10n.t(BackgroundJobMessages.DeleteManyConfirm, {
            count: jobs.length,
          });
    const ok = await window.showWarningMessage(
      prompt,
      { modal: true },
      BackgroundJobMessages.Delete,
    );
    if (ok !== BackgroundJobMessages.Delete) {
      return;
    }
    const deleted: string[] = [];
    for (const job of jobs) {
      try {
        await this.active.deleteJob(job.id);
        deleted.push(job.id);
        this.watched.delete(job.id);
      } catch (error) {
        window.showErrorMessage(
          l10n.t(BackgroundJobMessages.DeleteError, {
            name: jobTitle(job),
            message: backgroundJobErrorMessage(error),
          }),
        );
      }
    }
    this.provider.remove(deleted);
  }

  private async reload(job: ExecutionJob): Promise<void> {
    try {
      const fresh = await this.active.getJob(job.id);
      this.provider.upsert(fresh);
      if (isTerminal(fresh.state)) {
        this.finished(fresh);
      }
    } catch (error) {
      if (error instanceof JobNotFoundError) {
        this.provider.remove([job.id]);
      }
    }
  }

  // ---------------------------------------------------------------- watching

  /**
   * Follow a job submitted in this window, even while the view is hidden, so
   * its end can be announced.
   */
  private watch(job: ExecutionJob, backend: JobsBackend): void {
    if (isTerminal(job.state)) {
      return;
    }
    this.watched.set(job.id, backend);
    if (!this.watchTimer) {
      this.watchTimer = setInterval(
        () => void this.pollWatched(),
        Math.max(WATCH_INTERVAL_MS, REFRESH_INTERVAL_MS),
      );
    }
  }

  private async pollWatched(): Promise<void> {
    for (const [id, backend] of [...this.watched]) {
      try {
        const state = await backend.getState(id);
        if (isTerminal(state)) {
          const job = await backend.getJob(id);
          // The view shows another profile's jobs by now.
          if (backend === this.active.current()) {
            this.provider.upsert(job);
          }
          this.finished(job);
        }
      } catch (error) {
        if (error instanceof JobNotFoundError) {
          this.watched.delete(id);
        }
      }
    }
    if (!this.watched.size && this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = undefined;
    }
  }

  private programOfRun(jobId: string): Uri | undefined {
    return this.programs.get(jobId)?.uri;
  }

  /**
   * Write the log, listing and HTML of a job that ended beside its program,
   * as SAS Studio does (#263).
   */
  private async saveOutput(
    job: ExecutionJob,
    backend: JobsBackend,
    { uri, profile }: { uri: Uri; profile: string },
  ): Promise<void> {
    // The same folder path on another profile's server is another folder.
    if (
      uri.scheme.startsWith("sas") &&
      profile !== profileConfig.getActiveProfile()
    ) {
      warnNotSaved(
        uri,
        l10n.t("the connection profile changed while the job ran"),
      );
      return;
    }
    try {
      const output = await jobOutput(job, backend, (part, error) =>
        this.log(
          `Could not read the ${part} of ${job.id}: ${backgroundJobErrorMessage(error)}`,
        ),
      );
      await saveProgramOutput(uri, output, { backgroundJob: true });
    } catch (error) {
      this.log(
        `Could not save the output of ${job.id}: ${backgroundJobErrorMessage(error)}`,
      );
    }
  }

  /** Announce the end of a job submitted in this window, once. */
  private finished(job: ExecutionJob): void {
    if (!this.watched.has(job.id)) {
      return;
    }
    const backend = this.watched.get(job.id)!;
    this.watched.delete(job.id);
    const program = this.programs.get(job.id);
    if (program && isTerminal(job.state)) {
      void this.saveOutput(job, backend, program);
    }
    const name = jobTitle(job);
    const actions = [
      BackgroundJobMessages.OpenLog,
      BackgroundJobMessages.OpenResults,
    ];
    let shown: Thenable<string | undefined>;
    switch (outcomeOf(job.state, !!job.error)) {
      case "success":
        shown = window.showInformationMessage(
          l10n.t(BackgroundJobMessages.Completed, { name }),
          ...actions,
        );
        break;
      case "warning":
        if (job.state === "completed") {
          // Completed, but SAS reported warnings, e.g. an unresolved macro
          // reference; the server records them as the job's error.
          shown = window.showWarningMessage(
            l10n.t(BackgroundJobMessages.CompletedWithWarnings, {
              name,
              message: jobErrorText(job.error),
            }),
            ...actions,
          );
          break;
        }
        shown = window.showWarningMessage(
          l10n.t(
            job.state === "timedOut"
              ? BackgroundJobMessages.TimedOut
              : BackgroundJobMessages.Canceled,
            { name },
          ),
          BackgroundJobMessages.OpenLog,
        );
        break;
      case "error":
        shown = window.showErrorMessage(
          l10n.t(BackgroundJobMessages.Failed, {
            name,
            message: jobErrorText(job.error),
          }),
          ...actions,
        );
        break;
      default:
        // A job that has not ended has nothing to announce.
        return;
    }
    void shown.then((choice) => {
      if (choice === BackgroundJobMessages.OpenLog) {
        void this.results.openLog(job);
      } else if (choice === BackgroundJobMessages.OpenResults) {
        void this.results.openResults(job);
      }
    });
  }

  dispose(): void {
    if (this.watchTimer) {
      clearInterval(this.watchTimer);
    }
    this.disposables.forEach((d) => d.dispose());
  }
}

// ---------------------------------------------------------------- helpers

/** The commands' targets: the selection when the node is part of it. */
function selected(node?: JobNode, nodes?: JobNode[]): ExecutionJob[] {
  const all = nodes?.length ? nodes : node ? [node] : [];
  return all.flatMap((n) => (n.kind === "job" ? [n.job] : []));
}
