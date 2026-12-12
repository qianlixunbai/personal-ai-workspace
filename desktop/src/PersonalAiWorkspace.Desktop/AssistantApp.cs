using System;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using PersonalAiWorkspace.Core;
using PersonalAiWorkspace.Desktop.Bridge;
using Forms = System.Windows.Forms;

namespace PersonalAiWorkspace.Desktop;

internal sealed class AssistantApp : Application, IAssistantController, IWorkspaceNativeActions
{
    private readonly SingleInstance single;
    private readonly CredentialStore credentials;
    private readonly CancellationTokenSource lifetime = new();
    private readonly RuntimeClient runtime;
    private readonly WorkspaceOperations workspaceOperations;
    private readonly WorkspaceConversations workspaceConversations;
    private readonly WorkspaceMemory workspaceMemory;
    private readonly WorkspaceKnowledge workspaceKnowledge;
    private readonly WorkspaceWebFetch workspaceWebFetch;
    private readonly WorkspaceModels workspaceModels;
    private readonly WorkspaceVision workspaceVision;
    private MemorySelectionWindow? workspaceSelector;
    private AssistantWindow window = null!;
    private MainWorkspaceWindow? workspace;
    private Forms.NotifyIcon? tray;
    private Forms.ContextMenuStrip? trayMenu;
    private HwndSource? messages;
    private HotkeyRegistration? hotkey;
    private HotkeyRegistration? quickActionsHotkey;
    private AssistantOperation? operation;
    private int operationContentVersion;
    private Task? activeOperation;
    private Task? activeCapture;
    private CancellationTokenSource? captureCancellation;
    private bool capturing;
    private bool exitRequested;
    private bool cleanedUp;
    public bool Busy => capturing || operation is not null;
    public bool Exiting { get; private set; }

    internal Forms.ContextMenuStrip? TrayMenu => trayMenu;
    internal MainWorkspaceWindow? Workspace => workspace;
    internal bool TrayVisible => tray?.Visible == true;
#if MMF3_ACCEPTANCE && DEBUG
    private readonly Mmf3AcceptanceLaunch? acceptance;
#if MMF3_PROFILE_ACCEPTANCE
    private readonly DevelopmentRuntimeOwner? runtimeOwner;
    private bool databaseSettingsOpen;
    private bool developmentStartupHandled;
    private int developmentStartupGeneration;
    private readonly bool syntheticLifecycleProbe;
    private readonly TaskCompletionSource<string> developmentStartup = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal Task<string> DevelopmentStartupCompletion => developmentStartup.Task;
    internal bool SwitchDevelopmentProfileRequested { get; private set; }
#endif
#endif
    internal AssistantApp(SingleInstance single, CredentialStore? testCredentials = null
#if MMF3_ACCEPTANCE && DEBUG
        , Mmf3AcceptanceLaunch? acceptance = null
#if MMF3_PROFILE_ACCEPTANCE
        , bool syntheticLifecycleProbe = false
#endif
#endif
        )
    {
        this.single = single;
#if MMF3_ACCEPTANCE && DEBUG
        this.acceptance = acceptance;
#if MMF3_PROFILE_ACCEPTANCE
        if (syntheticLifecycleProbe && acceptance?.RecoveryActivation is null) throw new InvalidOperationException("Synthetic activation required.");
        this.syntheticLifecycleProbe = syntheticLifecycleProbe;
#endif
        if (acceptance is not null)
        {
            acceptance.Validate();
            if (testCredentials is not null) throw new InvalidOperationException("Conflicting MMF3 credentials.");
            credentials = new CredentialStore(acceptance.CredentialTarget);
            runtime = RuntimeClient.CreateMmf3Acceptance(ReadCredential);
#if MMF3_PROFILE_ACCEPTANCE
            runtimeOwner = new DevelopmentRuntimeOwner(acceptance, runtime);
            runtimeOwner.Changed += ObserveDevelopmentStartup;
#endif
        }
        else
#endif
        {
            credentials = testCredentials ?? new CredentialStore();
            runtime = new RuntimeClient(ReadCredential);
        }
        workspaceOperations = new WorkspaceOperations(runtime, SelectWorkspaceMemoryAsync, text => Clipboard.SetText(text));
        workspaceConversations = new WorkspaceConversations(runtime, SelectWorkspaceMemoryAsync, new NativeConversationExport(()=>workspace), new NativeConversationDraftFiles(()=>workspace));
        workspaceMemory = new WorkspaceMemory(runtime);
        workspaceKnowledge = new WorkspaceKnowledge(runtime,new NativeKnowledgeSourceFiles(()=>workspace),new NativeKnowledgeAnswerExport(()=>workspace),new NativeKnowledgeSearchWorksetFiles(()=>workspace));
        workspaceWebFetch = new WorkspaceWebFetch(runtime, new NativeWebFetchConfirmation(() => workspace));
        workspaceModels = new WorkspaceModels(runtime, new NativeModelConfirmation(() => workspace));
        workspaceVision = new WorkspaceVision(runtime,new NativeVisionImages(()=>workspace,()=>workspaceVision?.PreviewClosed()),
            (intent,token)=>NativeVisionConfirmation.Confirm(workspace,intent,token));
        ShutdownMode = ShutdownMode.OnExplicitShutdown;
        DispatcherUnhandledException += (_, error) =>
        {
            error.Handled = true;
            MessageBox.Show("Assistant 遇到应用错误，将退出并释放资源。请重新启动；如重复出现，请报告发生步骤。", "Personal AI Assistant");
            Exiting = true;
            Shutdown(1);
        };
    }
    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        StartDevelopmentRuntime();
        // A capability-bound synthetic fixture exercises this Application/Dispatcher and the
        // same startup callback without installing hotkeys, tray UI or WebView on the user's desktop.
        if (syntheticLifecycleProbe) return;
#endif
        window = new AssistantWindow(this, runtime);
#if MMF3_ACCEPTANCE && DEBUG
        if (acceptance is not null) window.Title += " · " + Mmf3AcceptanceLaunch.Label;
#endif
        messages = new HwndSource(new HwndSourceParameters("Personal AI Assistant messages")
        { ParentWindow = new IntPtr(-3), WindowStyle = 0, Width = 0, Height = 0 });
        messages.AddHook(WindowMessage);
        bool enableHotkeys = true;
#if MMF3_ACCEPTANCE && DEBUG
        enableHotkeys = acceptance is null;
#if MMF3_PROFILE_ACCEPTANCE
        enableHotkeys |= runtimeOwner is not null;
#endif
#endif
        if (enableHotkeys)
        {
            try { hotkey = new HotkeyRegistration(messages.Handle); }
            catch (InvalidOperationException failure) { window.HotkeyText.Text = failure.Message; }
            try { quickActionsHotkey = new HotkeyRegistration(messages.Handle, id: HotkeyRegistration.QuickActionsId); }
            catch (InvalidOperationException failure) { window.HotkeyText.Text += "\n" + failure.Message; }
        }
        else window.HotkeyText.Text = "Isolated acceptance · hotkeys disabled";
        trayMenu = new Forms.ContextMenuStrip();
        trayMenu.Items.Add("Open Personal AI Workspace", null, (_, _) => Dispatcher.Invoke(ShowWorkspace));
        trayMenu.Items.Add("Quick Assistant / Quick Translate", null, (_, _) => Dispatcher.Invoke(ShowAssistant));
        trayMenu.Items.Add("检查 Runtime", null, async (_, _) => await CheckHealthAsync());
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (acceptance is not null)
        {
            trayMenu.Items.Add("当前开发 Profile：" + acceptance.RunId).Enabled = false;
            if (acceptance.OpenOnce) trayMenu.Items.Add("仅本次打开 · 不更改默认工作区").Enabled = false;
            var runtimeVersion = trayMenu.Items.Add("Java Runtime：未就绪");
            runtimeVersion.Enabled = false;
            trayMenu.Opening += (_, _) => runtimeVersion.Text = runtimeOwner?.RunningJarSha256 is string hash
                ? "运行中 Java JAR SHA-256：" + hash : "Java Runtime：未就绪";
            trayMenu.Items.Add("切换开发工作区…", null, async (_, _) =>
            {
                if (exitRequested) return;
                await ExitAsync(switchDevelopmentProfile: true);
            });
            trayMenu.Items.Add("备份与恢复维护说明…", null, (_, _) => MessageBox.Show(
                ProfileRecoveryWindow.Scope + "\n\n" + ProfileRecoveryWindow.RunningGuidance,
                "Personal AI Workspace · 备份与恢复维护", MessageBoxButton.OK, MessageBoxImage.Information));
        }
#endif
        trayMenu.Items.Add("退出", null, async (_, _) => await ExitAsync());
        tray = new Forms.NotifyIcon { Icon = SystemIcons.Application, Text = "Personal AI Workspace · Local Only", ContextMenuStrip = trayMenu, Visible = true };
#if MMF3_ACCEPTANCE && DEBUG
        if (acceptance is not null) tray.Text = Mmf3AcceptanceLaunch.Label;
#endif
        tray.DoubleClick += (_, _) => Dispatcher.Invoke(ShowWorkspace);
        single.Listen(() => Dispatcher.BeginInvoke(ShowWorkspace));
        RefreshCredentialStatus();
        ShowWorkspace();
        await CheckHealthAsync();
    }
    private IntPtr WindowMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (message == 0x0312 && (wParam.ToInt32() == HotkeyRegistration.Id || wParam.ToInt32() == HotkeyRegistration.QuickActionsId))
        {
            handled = true;
            if (!Busy && !exitRequested)
            {
                // Capture foreground before showing/activating our own window.
                IntPtr foreground = Native.GetForegroundWindow();
                activeCapture = CaptureAsync(foreground, wParam.ToInt32() == HotkeyRegistration.Id, Forms.Cursor.Position);
            }
        }
        return IntPtr.Zero;
    }
    private void ShowAssistant()
    {
        if (exitRequested) return;
        window.Show();
        if (window.WindowState == WindowState.Minimized) window.WindowState = WindowState.Normal;
        window.Activate();
    }
    internal void ShowWorkspace()
    {
        if (exitRequested) return;
        if (workspace is null)
        {
            workspace = new MainWorkspaceWindow(this, requestExit: () => ExitAsync()
#if MMF3_ACCEPTANCE && DEBUG
                , acceptance: acceptance
#endif
                );
            workspace.Closed += (_, _) => workspace = null;
        }
        MainWindow = workspace;
        workspace.Show();
        if (workspace.WindowState == WindowState.Minimized) workspace.WindowState = WindowState.Normal;
        workspace.Activate();
    }
    async Task<ShellStatus> IWorkspaceNativeActions.StatusAsync(CancellationToken cancellation)
    {
        var status = await new WorkspaceStatusProbe(runtime, ReadCredential).ReadAsync(cancellation);
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null && !(await runtimeOwner.ReadAsync(cancellation)).CanQueryStorage)
            return status with { Runtime=ShellRuntimeState.Unavailable, Credential=ShellCredentialState.Unavailable };
#endif
        return status;
    }
    async Task<StorageStatus> IWorkspaceNativeActions.StorageStatusAsync(CancellationToken cancellation)
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null && !(await runtimeOwner.ReadAsync(cancellation)).CanQueryStorage)
            throw new DesktopException(DesktopError.RuntimeUnavailable);
#endif
        var status = await runtime.GetStorageStatusAsync(cancellation);
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null && !runtimeOwner.Snapshot().CanQueryStorage)
            throw new DesktopException(DesktopError.RuntimeUnavailable);
#endif
        return status;
    }
    Task<FinanceOverview> IWorkspaceNativeActions.FinanceOverviewAsync(CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceOverviewAsync(cancellation), cancellation);
    Task<FinanceImportPage> IWorkspaceNativeActions.FinanceImportsAsync(int page, int size, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.ListFinanceImportsAsync(page, size, cancellation), cancellation);
    Task<FinanceImportSegment> IWorkspaceNativeActions.FinanceImportReceiptAsync(string id, int transactionPage, int accountImpactPage, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceImportReceiptAsync(id, transactionPage, accountImpactPage, cancellation), cancellation);
    Task<FinanceHistoryPage> IWorkspaceNativeActions.FinanceHistoryAsync(FinanceHistoryQuery query, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.ListFinanceHistoryAsync(query, cancellation), cancellation);
    Task<FinanceHistoryDetail> IWorkspaceNativeActions.FinanceHistoryDetailAsync(string id, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceHistoryDetailAsync(id, cancellation), cancellation);
    Task<FinanceHistoryTimeline> IWorkspaceNativeActions.FinanceHistoryTimelineAsync(string id, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceHistoryTimelineAsync(id, cancellation), cancellation);
    Task<FinanceAnnual> IWorkspaceNativeActions.FinanceAnnualAsync(int year, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceAnnualAsync(year, cancellation), cancellation);
    Task<FinanceDashboard> IWorkspaceNativeActions.FinanceDashboardAsync(CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceDashboardAsync(cancellation), cancellation);
    Task<FinancePortfolio> IWorkspaceNativeActions.FinancePortfolioAsync(CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinancePortfolioAsync(cancellation), cancellation);
    Task<FinanceMarketStatus> IWorkspaceNativeActions.FinanceMarketDataAsync(string? positionId, CancellationToken cancellation)
        => ReadFinanceAsync(() => positionId is null ? runtime.GetFinanceMarketDataAsync(cancellation) : runtime.RefreshFinanceMarketDataAsync(positionId, cancellation), cancellation);
    Task<FinanceBudgetAvailability> IWorkspaceNativeActions.FinanceBudgetsAsync(CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceBudgetsAsync(cancellation), cancellation);
    Task<FinanceAccountPage> IWorkspaceNativeActions.FinanceAccountsAsync(int page, int size, string status, string sort, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.ListFinanceAccountsAsync(page, size, status, sort, cancellation), cancellation);
    Task<FinanceAccount> IWorkspaceNativeActions.FinanceAccountAsync(string id, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceAccountAsync(id, cancellation), cancellation);
    Task<FinanceTransactionPage> IWorkspaceNativeActions.FinanceTransactionsAsync(FinanceTransactionQuery query, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.ListFinanceTransactionsAsync(query, cancellation), cancellation);
    Task<FinanceTransaction> IWorkspaceNativeActions.FinanceTransactionAsync(string kind, string id, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceTransactionAsync(kind, id, cancellation), cancellation);
    Task<FinanceAssetPage> IWorkspaceNativeActions.FinanceAssetsAsync(FinanceAssetQuery query, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.ListFinanceAssetsAsync(query, cancellation), cancellation);
    Task<FinanceAsset> IWorkspaceNativeActions.FinanceAssetAsync(string id, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinanceAssetAsync(id, cancellation), cancellation);
    Task<FinancePositionPage> IWorkspaceNativeActions.FinancePositionsAsync(FinancePositionQuery query, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.ListFinancePositionsAsync(query, cancellation), cancellation);
    Task<FinancePositionDetail> IWorkspaceNativeActions.FinancePositionAsync(string id, CancellationToken cancellation)
        => ReadFinanceAsync(() => runtime.GetFinancePositionAsync(id, cancellation), cancellation);
    private async Task<T> ReadFinanceAsync<T>(Func<Task<T>> read, CancellationToken cancellation)
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null && !(await runtimeOwner.ReadAsync(cancellation)).CanQueryStorage)
            throw new DesktopException(DesktopError.RuntimeUnavailable);
        var process = runtimeOwner?.OwnedProcessId;
#endif
        var result = await read();
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null && (!runtimeOwner.Snapshot().CanQueryStorage || process != runtimeOwner.OwnedProcessId))
            throw new DesktopException(DesktopError.RuntimeUnavailable);
#endif
        return result;
    }
    Task<StorageStartupStatus> IWorkspaceNativeActions.StorageStartupStatusAsync(CancellationToken cancellation)
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null) return runtimeOwner.ReadAsync(cancellation);
#endif
        return StorageStartupProbe.ReadAsync(new WorkspaceStatusProbe(runtime, ReadCredential), cancellation);
    }
    private event Action? credentialChanged;
    event Action? IWorkspaceNativeActions.CredentialChanged
    {
        add { credentialChanged += value; }
        remove { credentialChanged -= value; }
    }
    private void NotifyCredentialChanged()
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null) return; // Uses the child's private token, not Credential Manager.
#endif
        credentialChanged?.Invoke();
    }
    event Action<StorageStartupStatus>? IWorkspaceNativeActions.StorageStartupChanged
    {
        add {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
            if (runtimeOwner is not null) runtimeOwner.Changed += value;
#endif
        }
        remove {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
            if (runtimeOwner is not null) runtimeOwner.Changed -= value;
#endif
        }
    }
    WorkspaceOperations IWorkspaceNativeActions.Operations => workspaceOperations;
    WorkspaceConversations IWorkspaceNativeActions.Conversations => workspaceConversations;
    WorkspaceMemory IWorkspaceNativeActions.Memory => workspaceMemory;
    WorkspaceKnowledge IWorkspaceNativeActions.Knowledge => workspaceKnowledge;
    WorkspaceWebFetch IWorkspaceNativeActions.WebFetch => workspaceWebFetch;
    WorkspaceModels IWorkspaceNativeActions.Models => workspaceModels;
    WorkspaceVision IWorkspaceNativeActions.Vision => workspaceVision;
    private Task<System.Collections.Generic.IReadOnlyList<MemorySelection>?> SelectWorkspaceMemoryAsync(CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        if (exitRequested || workspace is null || workspaceSelector is not null) throw new InvalidOperationException();
        var picker = new MemorySelectionWindow(runtime) { Owner = workspace };
        workspaceSelector = picker;
        using var registration = cancellation.Register(() => Dispatcher.BeginInvoke(() => { if (!picker.IsClosed) picker.Close(); }));
        try { picker.ShowDialog(); cancellation.ThrowIfCancellationRequested(); return Task.FromResult(picker.Selection); }
        finally { workspaceSelector = null; workspace?.ReturnFocus(); }
    }
    Task IWorkspaceNativeActions.OpenAsync(NativeWorkspaceEntry entry, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        if (exitRequested || Busy) throw new InvalidOperationException("Native surface unavailable.");
        if (entry is NativeWorkspaceEntry.DatabaseSettings or NativeWorkspaceEntry.FinanceBinding or NativeWorkspaceEntry.MarketDataSettings)
        {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
            if (acceptance is not null && runtimeOwner is not null && !databaseSettingsOpen && workspace is not null)
            {
                databaseSettingsOpen = true;
                // Leave WebMessageReceived before entering a modal WPF message loop.
                return Dispatcher.InvokeAsync(() =>
                {
                    try
                    {
                        cancellation.ThrowIfCancellationRequested();
                        if (exitRequested || Busy) throw new InvalidOperationException("Native surface unavailable.");
                        Window dialog = entry == NativeWorkspaceEntry.MarketDataSettings
                            ? new MarketDataSettingsWindow(runtime, lifetime.Token) { Owner = workspace }
                            : entry == NativeWorkspaceEntry.FinanceBinding
                            ? new FinanceBindingWindow(acceptance, runtimeOwner, lifetime.Token) { Owner = workspace }
                            : new DatabaseSettingsWindow(acceptance, runtimeOwner, lifetime.Token) { Owner = workspace };
                        using var registration = cancellation.Register(() => Dispatcher.BeginInvoke(() => dialog.Close()));
                        dialog.ShowDialog(); cancellation.ThrowIfCancellationRequested();
                    }
                    finally { databaseSettingsOpen = false; workspace?.ReturnFocus(); }
                }, System.Windows.Threading.DispatcherPriority.Background).Task;
            }
#endif
            throw new WorkspaceOperationException("NATIVE_UNAVAILABLE", "数据库配置需要受信开发版桌面上下文。");
        }
        if(entry==NativeWorkspaceEntry.KnowledgeBackup){
            var maintenance=new KnowledgeBackupWindow(runtime){Owner=workspace??(Window)window};
            using var registration=cancellation.Register(()=>Dispatcher.BeginInvoke(()=>maintenance.Close()));
            try{maintenance.ShowDialog();cancellation.ThrowIfCancellationRequested();}finally{workspace?.ReturnFocus();}
            return Task.CompletedTask;
        }
        bool quickWasVisible = window.IsVisible;
        ShowAssistant();
        if (entry == NativeWorkspaceEntry.LegacyAssistant) return Task.CompletedTask;
        try { window.OpenWorkspaceEntry(entry); }
        finally
        {
            if (entry != NativeWorkspaceEntry.CredentialFlow)
            {
                if (!quickWasVisible) window.Hide();
                workspace?.ReturnFocus();
            }
        }
        return Task.CompletedTask;
    }
    private async Task CaptureAsync(IntPtr foreground, bool quickTranslate, System.Drawing.Point anchor)
    {
        window.ClearText();
        window.SelectTranslate();
        int version = window.ContentVersion;
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        captureCancellation = cancellation;
        capturing = true;
        window.SetBusy(true);
        window.ResultText.Clear();
        window.CopyButton.IsEnabled = false;
        window.StatusText.Text = "正在获取主动选区…";
        try
        {
            Native.GetWindowThreadProcessId(foreground, out uint processId);
            if (foreground == IntPtr.Zero || processId == Environment.ProcessId)
            { ShowAssistant(); window.StatusText.Text = "请在其他应用选中文字，或在此手动输入。"; return; }
            var selection = await SelectionWorker.CaptureAsync(foreground, cancellation.Token);
            string notice = "";
            if (selection.Status == SelectionStatus.Unsupported && selection.CopyAllowed && window.AllowCopyFallback)
            {
                var copied = await ControlledCopy.CaptureAsync(selection,
                    new NativeCopyPort(foreground, new IntPtr(selection.FocusWindow), messages!.Handle), cancellation.Token);
                selection = copied.Selection;
                notice = copied.Notice;
            }
            if (exitRequested || cancellation.IsCancellationRequested || window.ContentVersion != version) return;
            ShowAssistant();
            window.PositionNear(anchor);
            if (selection.Status == SelectionStatus.Success)
            {
                window.SetCapturedText(selection.Text!);
                capturing = false;
                if (quickTranslate) await SubmitAsync();
                else
                {
                    window.SetBusy(false);
                    window.StatusText.Text = "已取得选区，选择操作后开始。";
                    window.ActionSelector.Focus();
                }
            }
            else
            {
                // Clear any previous input so capture failure never translates stale text.
                window.InputText.Clear();
                window.StatusText.Text = notice.Length > 0 ? notice : SelectionText.For(selection.Status);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception)
        {
            if (!exitRequested && window.ContentVersion == version)
            { ShowAssistant(); window.StatusText.Text = SelectionText.For(SelectionStatus.Failed); }
        }
        finally
        {
            captureCancellation = null;
            capturing = false;
            if (!exitRequested) window.SetBusy(Busy);
        }
    }
    public async Task SubmitAsync()
    {
        if (Busy || exitRequested) return;
        if (window.MemoryNeedsReview) { window.StatusText.Text = ErrorText.For(DesktopError.MemorySelectionStale); return; }
        AssistantInput input;
        try { input = window.CreateInput(); }
        catch (DesktopException error)
        {
            window.StatusText.Text = error.Error == DesktopError.InvalidRequest
                ? "输入超出当前操作预算或为空；请缩短原文/问题。选区未被截断。" : error.Message;
            return;
        }
        var current = new AssistantOperation(runtime);
        operation = current;
        window.ResultText.Clear();
        window.CopyButton.IsEnabled = false;
        window.SetBusy(true);
        window.StatusText.Text = "正在提交请求…";
        activeOperation = RunOperationAsync(current, input);
        await activeOperation;
    }
    private async Task RunOperationAsync(AssistantOperation current, AssistantInput input)
    {
        operationContentVersion = window.ContentVersion;
        try
        {
            var result = await current.RunAsync(input, task =>
            {
                if (exitRequested || window.ContentVersion != operationContentVersion) return;
                window.StatusText.Text = task.Status switch
                {
                    TaskState.QUEUED => "正在排队…",
                    TaskState.RUNNING => "正在处理…",
                    TaskState.SUCCEEDED => "已完成，可复制结果。",
                    _ => ErrorText.For(task.Error ?? DesktopError.InternalError)
                };
            }, lifetime.Token, window.MemoryReferences);
            if (!exitRequested && window.ContentVersion == operationContentVersion && result.Status == TaskState.SUCCEEDED)
                window.ResultText.Text = result.Result!;
        }
        catch (DesktopException error)
        {
            if (exitRequested || window.ContentVersion != operationContentVersion) return;
            window.StatusText.Text = current.AdmissionOutcomeUnknown ? ErrorText.For(DesktopError.OutcomeUnknown) : error.Message;
            if (!current.Accepted) window.MemoryAdmissionFailed(error.Error);
        }
        catch (OperationCanceledException)
        {
            if (!exitRequested && window.ContentVersion == operationContentVersion)
                window.StatusText.Text = "取消已尽力发送，未确认的 Runtime 状态不能视为已取消。";
        }
        catch (Exception)
        { if (!exitRequested && window.ContentVersion == operationContentVersion) window.StatusText.Text = ErrorText.For(DesktopError.InternalError); }
        finally
        {
            operation = null;
            if (window.ContentVersion == operationContentVersion) window.MemoryOperationEnded(current.Accepted);
            if (!exitRequested) window.SetBusy(Busy);
            if (!window.IsVisible) window.ClearText();
        }
    }
    public void CancelOperation()
    {
        if (!Busy) return;
        window.ClearText();
        if (capturing)
        {
            captureCancellation?.Cancel();
            window.StatusText.Text = "捕获已取消；正在完成受控剪贴板清理。";
            window.CancelButton.IsEnabled = false;
            return;
        }
        if (operation is null) return;
        // Keep this operation's confirmation eligible; closing advances ContentVersion again.
        operationContentVersion = window.ContentVersion;
        operation.RequestCancel();
        window.StatusText.Text = "正在请求取消，等待确认…";
        window.CancelButton.IsEnabled = false;
    }
    public async Task CheckHealthAsync()
    {
        if (exitRequested) return;
        try { await runtime.CheckHealthAsync(lifetime.Token); window.HealthText.Text = HealthIdentity("Runtime UP · http://127.0.0.1:8765"); }
        catch (DesktopException error) { window.HealthText.Text = HealthIdentity(error.Message); }
        catch (OperationCanceledException) { }
    }
    private string HealthIdentity(string text)
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (acceptance is not null && acceptance.RecoveryActivation is null)
            return Mmf3AcceptanceLaunch.Label + " · " + text.Replace("http://127.0.0.1:8765",
                runtime.OwnedDevelopmentEndpoint?.AbsoluteUri.TrimEnd('/') ?? "本次原生连接", StringComparison.Ordinal);
#endif
#if MMF3_ACCEPTANCE && DEBUG
        if (acceptance is not null) return Mmf3AcceptanceLaunch.Label + " · " + text.Replace("8765", "18765", StringComparison.Ordinal);
#endif
        return text;
    }
    private string? ReadCredential()
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        if (runtimeOwner is not null) return runtimeOwner.ReadCredential();
#endif
#if MMF3_ACCEPTANCE && DEBUG
        acceptance?.Validate();
#endif
        return credentials.Load();
    }
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
    internal DevelopmentRuntimeOwner? DevelopmentRuntime => runtimeOwner;
    internal void StartDevelopmentRuntime() => runtimeOwner?.Start(lifetime.Token);
    private void ObserveDevelopmentStartup(StorageStartupStatus status)
    {
        Dispatcher.BeginInvoke(new Action(async () =>
        {
            if (exitRequested) return;
            if (status.Failure == "STARTING")
            {
                developmentStartupGeneration++;
                developmentStartupHandled = false;
                return;
            }
            if (developmentStartupHandled) return;
            developmentStartupHandled = true;
            int generation = developmentStartupGeneration;
            string? failure = status.CanQueryStorage ? null : status.Failure;
            if (failure is null)
            {
                try
                {
                    var storage = await runtime.GetStorageStatusAsync(lifetime.Token);
                    if (storage.ErrorCode != "NONE") failure = storage.ErrorCode;
                    else if (storage.ProfileState is not ("POSTGRESQL" or "LEGACY_SQLITE" or "NEW_PROFILE")) failure = "STORAGE_UNAVAILABLE";
                    else if(runtimeOwner is not null)await runtimeOwner.CompleteRecoveryActivationAsync(lifetime.Token);
                }
                catch (OperationCanceledException) when (exitRequested) { return; }
                catch (Exception) { failure = "STORAGE_UNAVAILABLE"; }
            }
            if (exitRequested || generation != developmentStartupGeneration) return;
            if (failure is not null)
            {
                developmentStartup.TrySetResult(failure);
                if (syntheticLifecycleProbe) return;
                string reason = failure switch
                {
                    "DATABASE_AUTHENTICATION_FAILED" or "NATIVE_AUTHENTICATION_UNAVAILABLE" or "AUTHENTICATION_FAILED" => "工作区认证失败。",
                    "CREDENTIAL_UNAVAILABLE" => "工作区所需凭据不可用。",
                    "DATABASE_CONNECTION_FAILED" or "CONNECTION_FAILED" => "无法连接工作区数据库。",
                    "CONFIGURATION_MISSING" => "工作区的数据库配置或数据文件缺失，请保留原目录并核对备份。",
                    "POSTGRESQL_NOT_CONFIGURED" => "此工作区需要原有的 PostgreSQL 配置，请保留原目录并核对凭据。",
                    "DATABASE_IDENTITY_MISMATCH" => "数据库身份与此工作区的绑定不符，请核对原数据库。",
                    "CONFIGURATION_UNTRUSTED" => "工作区配置已损坏或未通过可信校验。",
                    "SCHEMA_INCOMPATIBLE" => "工作区数据库版本或结构不受支持。",
                    "HISTORY_MIGRATION_REQUIRED" => "缺少问答历史来源证明，已停止启用。请保留原工作区和历史库。",
                    "SCHEMA_NOT_READY" => "工作区数据库结构尚未就绪。",
                    _ => "工作区未通过启动或存储校验。"
                };
                if (MessageBox.Show(workspace ?? (Window)window, reason + "\n\n保留上次成功的工作区记录，不会自动修复、重建或切换到 SQLite。是否重新选择工作区？\n也可稍后从托盘选择“切换开发工作区…”。",
                    "Personal AI Workspace · 工作区不可用", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) == MessageBoxResult.Yes)
                    await ExitAsync(switchDevelopmentProfile: true);
                return;
            }
            // Isolated activation is never a request to change the user's default workspace.
            // Real ordinary selection continues through the existing Save path below.
            if (acceptance?.RecoveryActivation is not null)
            {
                developmentStartup.TrySetResult("ACTIVE_SYNTHETIC");
                return;
            }
            try
            {
                acceptance!.Validate();
                if (acceptance.OpenOnce)
                {
                    developmentStartup.TrySetResult("READY_OPEN_ONCE");
                    return;
                }
                DevelopmentWorkspaceSelection.Save(acceptance.RunId);
                developmentStartup.TrySetResult("READY_SELECTION_SAVED");
            }
            catch (Exception)
            {
                developmentStartup.TrySetResult("READY_SELECTION_UNSAVED");
                MessageBox.Show(workspace ?? (Window)window, "工作区已打开，但无法保存上次使用的工作区记录。下次启动可能需要重新选择；现有工作区和数据库配置未改写。",
                    "Personal AI Workspace · 无法记住工作区", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
        }));
    }
#endif
    private bool RefreshCredentialStatus()
    {
        try
        {
            bool ready = ReadCredential() is not null;
            window.CredentialText.Text = ready ? "凭据已保存在 Windows Credential Manager · 同一本机信任域" : ErrorText.For(DesktopError.CredentialMissing);
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
            if (runtimeOwner is not null && ready) window.CredentialText.Text = "本次受控开发 Runtime 的会话凭据已就绪";
#endif
            return ready;
        }
        catch (DesktopException error) { window.CredentialText.Text = error.Message; return false; }
    }
    public async Task ImportCredentialAsync(string file)
    {
        if (Busy || exitRequested) return;
        try
        {
#if MMF3_ACCEPTANCE && DEBUG
            if (acceptance is not null) file = acceptance.ValidateTokenImport(file);
#endif
            credentials.Import(file);
            NotifyCredentialChanged();
            RefreshCredentialStatus();
            // Authenticated probe confirms imported credential without creating a task.
            await ProbeCredentialAsync();
        }
        catch (DesktopException error) { window.CredentialText.Text = error.Message; }
        catch (OperationCanceledException) { }
    }
    private async Task ProbeCredentialAsync()
    {
        // Provider readiness is authenticated and distinguishes bad auth from provider state.
        await runtime.CheckCredentialAsync(lifetime.Token);
        window.CredentialText.Text = "凭据有效 · Windows Credential Manager · single trust domain";
    }
    public void ForgetCredential()
    {
        if (Busy) return;
        try
        {
#if MMF3_ACCEPTANCE && DEBUG
            acceptance?.Validate();
#endif
            credentials.Forget();
            NotifyCredentialChanged();
            RefreshCredentialStatus();
        }
        catch (DesktopException error) { window.CredentialText.Text = error.Message; }
    }
    internal async Task ExitAsync(bool switchDevelopmentProfile = false)
    {
        if (exitRequested) return;
        if (workspace is not null && !workspace.TryDiscardEditor()) return;
        if (!window.CloseMemory()) return;
        exitRequested = true;
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        SwitchDevelopmentProfileRequested = switchDevelopmentProfile;
#endif
        workspaceSelector?.Close();
        if (workspace is not null) await workspace.ShutdownAsync();
        await workspaceOperations.ShutdownAsync();
        window.CloseMemorySelector(); window.ClearMemorySelection();
        window.CloseBrowserPairing();
        window.CloseWorkspaceBackup();
        hotkey?.Dispose();
        quickActionsHotkey?.Dispose();
        captureCancellation?.Cancel();
        operation?.RequestCancel();
        if (activeOperation is not null) await Task.WhenAny(activeOperation, Task.Delay(5000));
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        Task runtimeStop = runtimeOwner?.StopAsync() ?? Task.CompletedTask;
#endif
        lifetime.Cancel();
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        await runtimeStop;
#endif
        if (activeCapture is not null) await Task.WhenAny(activeCapture, Task.Delay(3000));
        if (activeOperation is not null) await Task.WhenAny(activeOperation, Task.Delay(2500));
        Exiting = true;
        Shutdown();
    }
    protected override void OnExit(ExitEventArgs e)
    {
        Cleanup();
        base.OnExit(e);
    }
    internal void Cleanup()
    {
        if (cleanedUp) return;
        cleanedUp = true;
        window?.CloseBrowserPairing();
        window?.CloseWorkspaceBackup();
        // Normal exit awaits profile cleanup in ExitAsync. Emergency exit still disposes the controller.
        workspace?.DisposeImmediately();
        workspaceSelector?.Close();
        workspaceOperations.Dispose();
        window?.CloseMemorySelector();
        single.StopListening();
        lifetime.Cancel();
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        developmentStartup.TrySetResult("CLOSED");
        runtimeOwner?.Dispose();
#endif
        hotkey?.Dispose();
        quickActionsHotkey?.Dispose();
        messages?.RemoveHook(WindowMessage);
        messages?.Dispose();
        if (tray is not null) { tray.Visible = false; tray.Dispose(); }
        trayMenu?.Dispose();
        runtime.Dispose();
        lifetime.Dispose();
        window?.ClearText();
    }
}
