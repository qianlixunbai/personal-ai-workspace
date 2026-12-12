#if MMF3_PROFILE_ACCEPTANCE && DEBUG
using Microsoft.Win32.SafeHandles;
using PersonalAiWorkspace.WindowsSecurity;
using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace PersonalAiWorkspace.Desktop;

// A single native maintenance lease. C1 registers one initial synthetic Profile per new
// cluster. No adoption of a running server, implicit re-initialization or service control.
internal sealed class ManagedPostgresqlInstance : IDisposable
{
    private readonly List<IDisposable> held = [];
    private readonly string instanceId, profileId, root, bin;
    private readonly SecurityIdentifier sid;
    private byte[] entropy = [], encrypted = [];
    private Process? owner;
    private bool shutdownRequested;
    internal int Port { get; private set; }
    internal string SystemIdentifier { get; private set; } = "";
    internal string DataDirectory => Path.Combine(root, "data");
    private string PgFile(string name) => Path.Combine(DataDirectory, name);
    private static string Shell => Path.Combine(Environment.SystemDirectory, "cmd.exe");

    private sealed record Registration(int Major, string InstanceId, string ProfileId, int Port,
        string SystemIdentifier, string Configuration, byte[] Password);

    internal static ManagedPostgresqlInstance Open(Mmf3AcceptanceLaunch profile, bool create, string instanceId)
    {
        if (!Regex.IsMatch(instanceId, @"\A[0-9a-f]{32}\z") || profile.RecoveryActivation is not null)
            throw new IOException("PG_INSTANCE_REJECTED");
        profile.Validate();
        Mmf3ProfileNative.Verify(profile);
        using var user = WindowsIdentity.GetCurrent(TokenAccessLevels.Query);
        var sources = TrustedDevelopmentRuntimeSources.Open(withPostgres: true);
        ManagedPostgresqlInstance? lease = null;
        try
        {
            lease = new(profile, instanceId, user.User!, sources.PostgresBin);
            lease.held.Add(sources);
            lease.Bind(profile, create);
            return lease;
        }
        catch
        {
            if (lease is null) sources.Dispose();
            else lease.Dispose();
            throw;
        }
    }

    private ManagedPostgresqlInstance(Mmf3AcceptanceLaunch profile, string id, SecurityIdentifier user, string directory)
    {
        instanceId = id;
        profileId = profile.RunId;
        sid = user;
        bin = directory;
        // Resolve beside the verified physical Profile (LocalAppData may be virtualized).
        root = Path.Combine(Directory.GetParent(profile.Root)!.Parent!.FullName, "Database", "17", id);
        // Windows pg_ctl internally invokes cmd.exe, even when called without a shell.
        if ((root + bin).IndexOfAny(['%', '!', '"', ';']) >= 0) throw new IOException("PG_PATH_REJECTED");
    }

    private void Bind(Mmf3AcceptanceLaunch profile, bool create)
    {
        var binding = WindowsProfileSecurity.BindRoot(profileId);
        held.Add(binding);
        if (binding.Root != profile.Root) throw new IOException("PG_PROFILE_CHANGED");
        var intent = OpenFile(Path.Combine(profile.Root, "evidence", "managed-postgresql.intent"));
        held.Add(intent);
        Span<byte> registered = stackalloc byte[32];
        if (intent.Length != registered.Length) throw new IOException("PG_INSTANCE_REJECTED");
        intent.ReadExactly(registered);
        if (Encoding.ASCII.GetString(registered) != instanceId) throw new IOException("PG_INSTANCE_REJECTED");
        string parent = Path.GetDirectoryName(root)!;
        foreach (string directory in new[] { Path.GetDirectoryName(parent)!, parent })
        {
            if (create && !Exists(directory)) WindowsProfileSecurity.CreateDirectory(directory, sid);
            HoldDirectory(directory);
        }
        string path = Path.Combine(parent, "maintenance.lock");
        // One exclusive file under the SID-private root serializes operations across sessions.
        held.Add(OpenFile(path, create && !Exists(path) ? FileMode.CreateNew : FileMode.Open, FileShare.None));
        string registration = root + ".dpapi";
        if (create)
        {
            if (Exists(registration) || Exists(root) || Directory.EnumerateFileSystemEntries(Path.Combine(profile.Root, "data")).Any()
                || new DriveInfo(Path.GetPathRoot(root)!).AvailableFreeSpace < 256L * 1024 * 1024)
                throw new IOException("PG_NEW_TARGET_REQUIRED");
            WindowsProfileSecurity.CreateDirectory(root, sid);
        }
        string rootKey = HoldDirectory(root);
        if (create) WindowsProfileSecurity.CreateDirectory(DataDirectory, sid);
        string dataKey = HoldDirectory(DataDirectory);
        entropy = Encoding.ASCII.GetBytes($"PAW-PG17/1/{instanceId}/{profileId}/{rootKey}/{dataKey}/"
            + SyntheticRecoveryPublication.FileIdentity(binding.Leaf, profile.Root, true));

        if (create) Initialize(registration);
        var file = OpenFile(registration);
        held.Add(file);
        if (file.Length is < 1 or > 16384) throw new IOException("PG_REGISTRATION_REJECTED");
        encrypted = new byte[(int)file.Length];
        file.ReadExactly(encrypted);
        var stamp = Unprotect();
        CryptographicOperations.ZeroMemory(stamp.Password);
        Port = stamp.Port;
        SystemIdentifier = stamp.SystemIdentifier;
        if (stamp.Major != 17 || stamp.InstanceId != instanceId || stamp.ProfileId != profileId
            || Port is < 49152 or > 65535 || stamp.Configuration != ConfigurationHash(pin: true))
            throw new IOException("PG_REGISTRATION_REJECTED");
    }

    private void Initialize(string registration)
    {
        if (Directory.EnumerateFileSystemEntries(root).Count() != 1 || Directory.EnumerateFileSystemEntries(DataDirectory).Any())
            throw new IOException("PG_NEW_TARGET_REQUIRED");
        Port = RandomNumberGenerator.GetInt32(49152, 65536);
        RequireListener(null);
        byte[] password = new byte[64];
        Span<byte> seed = stackalloc byte[32];
        RandomNumberGenerator.Fill(seed);
        Convert.TryToHexStringLower(seed, password, out _);
        CryptographicOperations.ZeroMemory(seed);
        try
        {
            InitDb(password);
            string database = "paw_w_" + profileId;
            Configure("pg_hba.conf", append: false, $"""
                host postgres,{database} paw_admin 127.0.0.1/32 scram-sha-256
                host {database} w_app_{profileId} 127.0.0.1/32 scram-sha-256
                host all all all reject

                """);
            Configure("postgresql.conf", append: true, $"""

                cluster_name = 'paw_{instanceId}'
                port = {Port}
                listen_addresses = '127.0.0.1'
                unix_socket_directories = ''
                password_encryption = 'scram-sha-256'
                jit = off
                logging_collector = off
                log_destination = 'stderr'
                log_statement = 'none'
                log_min_error_statement = 'panic'
                log_min_duration_statement = -1
                log_duration = off
                log_parameter_max_length_on_error = 0

                """);
            var stamp = new Registration(17, instanceId, profileId, Port, ControlIdentifier(), ConfigurationHash(pin: false), password);
            byte[] plain = JsonSerializer.SerializeToUtf8Bytes(stamp);
            try
            {
                byte[] cipher = ProtectedData.Protect(plain, entropy, DataProtectionScope.CurrentUser);
                using var file = OpenFile(registration, FileMode.CreateNew, FileShare.None);
                file.Write(cipher);
                file.Flush(true);
            }
            finally { CryptographicOperations.ZeroMemory(plain); }
        }
        finally { CryptographicOperations.ZeroMemory(password); }
    }

    private void Configure(string name, bool append, string text)
    {
        using var file = OpenFile(PgFile(name), FileMode.Open, FileShare.None, writable: true);
        if (append) file.Seek(0, SeekOrigin.End);
        else file.SetLength(0);
        file.Write(Encoding.UTF8.GetBytes(text));
        file.Flush(true);
    }

    private void InitDb(byte[] password)
    {
        // PG17 reads --pwfile via fopen. Use a single-use private pipe, never a temporary
        // cleartext file. On Windows initdb re-executes itself with a restricted token.
        string name = "paw-" + Guid.NewGuid().ToString("N");
        using var pipe = new NamedPipeServerStream(name, PipeDirection.Out, 1, PipeTransmissionMode.Byte,
            PipeOptions.CurrentUserOnly | PipeOptions.Asynchronous);
        var connect = pipe.WaitForConnectionAsync();
        using var init = Launch("initdb", "-D", DataDirectory, "-U", "paw_admin", "--locale=C", "--encoding=UTF8",
            "--auth=scram-sha-256", "--data-checksums", "--no-clean", @"--pwfile=\\.\pipe\" + name);
        _ = init.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
        _ = init.StandardError.BaseStream.CopyToAsync(Stream.Null);
        if (Task.WaitAny([connect, init.WaitForExitAsync()], 20000) != 0 || !connect.IsCompletedSuccessfully
            || !GetNamedPipeClientProcessId(pipe.SafePipeHandle, out int pid))
            throw new IOException("PG_INIT_PIPE_FAILED");
        using var client = Process.GetProcessById(pid);
        RequireImage(client, Path.Combine(bin, "initdb.exe"));
        if (Parent(client) != init.Id || init.HasExited) throw new IOException("PG_INIT_OWNER_REJECTED");
        pipe.Write(password);
        pipe.WriteByte(10);
        RequireExit(init, 60000, "PG_INIT_FAILED");
    }

    private Registration Unprotect()
    {
        byte[] plain = ProtectedData.Unprotect(encrypted, entropy, DataProtectionScope.CurrentUser);
        try { return JsonSerializer.Deserialize<Registration>(plain) ?? throw new IOException("PG_REGISTRATION_REJECTED"); }
        finally { CryptographicOperations.ZeroMemory(plain); }
    }

    internal byte[] AuthorizeSetup(int childId, bool fresh)
    {
        VerifyRunning();
        if (!fresh) return Encoding.ASCII.GetBytes($"{Port}/{SystemIdentifier}");
        return ProtectedData.Protect(encrypted, Encoding.ASCII.GetBytes($"PAW-PG17/FRESH/{childId}"),
            DataProtectionScope.CurrentUser);
    }

    private string ConfigurationHash(bool pin)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (string name in new[] { "PG_VERSION", "postgresql.conf", "postgresql.auto.conf", "pg_hba.conf", "pg_ident.conf" })
        {
            var file = OpenFile(PgFile(name));
            if (pin) held.Add(file);
            try
            {
                if (file.Length > 131072) throw new IOException("PG_CONFIG_REJECTED");
                hash.AppendData(SHA256.HashData(file));
            }
            finally { if (!pin) file.Dispose(); }
        }
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    private string ControlIdentifier()
    {
        using var child = Launch("pg_controldata", "-D", DataDirectory);
        var output = child.StandardOutput.ReadToEndAsync();
        var errors = child.StandardError.ReadToEndAsync();
        RequireExit(child, 10000, "PG_CONTROL_FAILED");
        if (!output.Wait(2000) || !errors.Wait(2000) || errors.Result.Length != 0
            || !Regex.IsMatch(output.Result, @"(?m)^Database cluster state:\s+shut down\s*$")
            || !Regex.IsMatch(output.Result, @"(?m)^Data page checksum version:\s+1\s*$"))
            throw new IOException("PG_CONTROL_REJECTED");
        string id = Regex.Match(output.Result, @"(?m)^Database system identifier:\s+([1-9][0-9]{0,19})\s*$").Groups[1].Value;
        if (id.Length == 0) throw new IOException("PG_SYSTEM_ID_MISSING");
        return id;
    }

    internal void Start()
    {
        if (owner is not null || held.Count == 0 || Exists(PgFile("postmaster.pid")))
            throw new IOException("PG_NOT_STOPPED");
        // Never clean up a left-over pid, follow a tablespace junction, or enter recovery
        // with an unverified data tree. Abnormal exits require a separate reconciliation.
        foreach (string name in new[] { "standby.signal", "recovery.signal", "backup_label" })
            if (Exists(PgFile(name))) throw new IOException("PG_RECOVERY_REQUIRED");
        if (Directory.EnumerateFileSystemEntries(DataDirectory, "*", SearchOption.AllDirectories)
                .Any(path => (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            || Directory.EnumerateFileSystemEntries(PgFile("pg_tblspc")).Any()
            || !File.ReadAllText(PgFile("PG_VERSION")).Trim().Equals("17", StringComparison.Ordinal)
            || ControlIdentifier() != SystemIdentifier)
            throw new IOException("PG_DATA_REJECTED");
        RequireListener(null);
        string postgres = Path.Combine(bin, "postgres.exe");
        using var launch = Launch("pg_ctl", "start", "-D", DataDirectory, "-p", postgres, "-l", "NUL", "-s", "-w", "-t", "30");
        try
        {
            RequireExit(launch, 35000, "PG_START_FAILED");
            Claim(launch);
        }
        catch
        {
            // pg_ctl timeout does not cancel startup. Keep the launcher handle and all pins
            // for a short reconciliation window. Never signal a partially identified PID.
            var wait = Stopwatch.StartNew();
            while (owner is null)
            {
                try { Claim(launch); }
                catch (Exception)
                {
                    if (wait.Elapsed >= TimeSpan.FromSeconds(5)) throw new IOException("PG_START_UNCONFIRMED");
                    System.Threading.Thread.Sleep(150);
                }
            }
            Stop();
            throw;
        }
    }

    private void Claim(Process launch)
    {
        // Windows pg_ctl starts a restricted cmd.exe which waits for postgres.exe.
        // Require this launch's descendant, not just a matching path, PID or ready port.
        using var file = OpenFile(PgFile("postmaster.pid"));
        var candidate = Process.GetProcessById(PostmasterId(file, out long started));
        try
        {
            using var shell = Process.GetProcessById(Parent(candidate));
            RequireImage(shell, Shell);
            if (Parent(shell) != launch.Id || shell.StartTime < launch.StartTime || candidate.StartTime < shell.StartTime)
                throw new IOException("PG_LAUNCH_REJECTED");
            CheckOwner(candidate, started);
            owner = candidate; // Preserve this generation's process handle through shutdown.
        }
        catch { candidate.Dispose(); throw; }
    }

    internal void VerifyRunning()
    {
        using var file = OpenFile(PgFile("postmaster.pid"));
        VerifyRunning(file);
    }

    private void VerifyRunning(FileStream file)
    {
        if (owner is null || PostmasterId(file, out long started) != owner.Id) throw new IOException("PG_OWNER_CHANGED");
        CheckOwner(owner, started);
    }

    private void CheckOwner(Process process, long started)
    {
        RequireImage(process, Path.Combine(bin, "postgres.exe"));
        if (Math.Abs(new DateTimeOffset(process.StartTime).ToUnixTimeSeconds() - started) > 5)
            throw new IOException("PG_GENERATION_CHANGED");
        RequireListener(process.Id);
        if (process.HasExited) throw new IOException("PG_ALREADY_EXITED");
    }

    private int PostmasterId(FileStream file, out long started)
    {
        if (file.Length is < 1 or > 4096) throw new IOException("PG_PID_REJECTED");
        using var reader = new StreamReader(file, Encoding.UTF8, false, leaveOpen: true);
        string[] lines = reader.ReadToEnd().Replace("\r\n", "\n").Split('\n');
        if (lines.Length < 8 || !int.TryParse(lines[0], out int pid) || pid <= 0
            || !lines[1].Replace('/', '\\').Equals(DataDirectory, StringComparison.OrdinalIgnoreCase)
            || !long.TryParse(lines[2], out started) || lines[3] != Port.ToString()
            || lines[5] != "127.0.0.1" || lines[7].Trim() != "ready")
            throw new IOException("PG_PID_REJECTED");
        return pid;
    }

    internal void Stop()
    {
        if (owner is null) throw new IOException("PG_OWNER_REQUIRED");
        if (!shutdownRequested)
        {
            // Pin the exact file read by pg_ctl until the fast shutdown request is sent.
            // Release it before waiting, so the postmaster itself can update/remove the PID.
            using (var file = OpenFile(PgFile("postmaster.pid")))
            {
                VerifyRunning(file);
                using var stop = Launch("pg_ctl", "stop", "-D", DataDirectory, "-m", "fast", "-W", "-s");
                shutdownRequested = true;
                RequireExit(stop, 10000, "PG_STOP_FAILED");
            }
        }
        if (!owner.WaitForExit(30000) || owner.ExitCode != 0 || Exists(PgFile("postmaster.pid"))
            || ControlIdentifier() != SystemIdentifier) throw new IOException("PG_STOP_UNCONFIRMED");
        RequireListener(null);
        owner.Dispose();
        owner = null;
        shutdownRequested = false;
    }

    public void Dispose()
    {
        try
        {
            // Retain the verified process through final confirmation. An uncertain signal
            // is never resent, and an unowned server is never stopped.
            if (owner is not null) Stop();
        }
        finally
        {
            owner?.Dispose();
            owner = null;
            for (int i = held.Count - 1; i >= 0; i--) held[i].Dispose();
            held.Clear();
        }
    }

    private Process Launch(string tool, params string[] arguments)
    {
        var info = new ProcessStartInfo(Path.Combine(bin, tool + ".exe"))
        {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = bin,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (string arg in arguments) info.ArgumentList.Add(arg);
        info.Environment.Clear();
        info.Environment["WINDIR"] = info.Environment["SystemRoot"] = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        info.Environment["TEMP"] = info.Environment["TMP"] = root;
        info.Environment["COMSPEC"] = Shell;
        info.Environment["PATH"] = bin + ";" + Environment.SystemDirectory;
        info.Environment["LC_ALL"] = "C";
        return Process.Start(info) ?? throw new IOException("PG_TOOL_FAILED");
    }

    private static void RequireExit(Process process, int milliseconds, string error)
    {
        if (!process.WaitForExit(milliseconds) || process.ExitCode != 0) throw new IOException(error);
    }

    private static bool Exists(string path)
    {
        try { _ = File.GetAttributes(path); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private string HoldDirectory(string path)
    {
        var pin = WindowsProfileSecurity.HoldDirectories(path);
        held.Add(pin);
        WindowsProfileSecurity.ValidatePrivate(pin.Handles[^1], sid, true);
        return SyntheticRecoveryPublication.FileIdentity(pin.Handles[^1], path, true);
    }

    private FileStream OpenFile(string path, FileMode mode = FileMode.Open, FileShare share = FileShare.Read, bool writable = false)
    {
        var file = new FileStream(path, mode, writable || mode == FileMode.CreateNew ? FileAccess.ReadWrite : FileAccess.Read, share);
        try
        {
            _ = SyntheticRecoveryPublication.FileIdentity(file.SafeFileHandle, path, false);
            var acl = file.GetAccessControl();
            acl.SetAccessRuleProtection(true, true); // Validate inherited grants in memory; do not edit the ACL.
            WindowsProfileSecurity.ValidatePrivate(acl, sid);
            return file;
        }
        catch { file.Dispose(); throw; }
    }

    private void RequireImage(Process process, string expected)
    {
        if (process.HasExited || !string.Equals(process.MainModule?.FileName, expected, StringComparison.OrdinalIgnoreCase)
            || !OpenProcessToken(process.SafeHandle, TokenAccessLevels.Query, out var token))
            throw new IOException("PG_PROCESS_REJECTED");
        using (token)
        using (var identity = new WindowsIdentity(token.DangerousGetHandle()))
            if (identity.User != sid) throw new IOException("PG_SID_REJECTED");
    }

    private static int Parent(Process process)
    {
        if (NtQueryInformationProcess(process.SafeHandle, 0, out var info, Marshal.SizeOf<BasicProcess>(), out _) != 0)
            throw new IOException("PG_PARENT_REJECTED");
        return checked((int)info.Parent);
    }

    private void RequireListener(int? expected)
    {
        int found = 0;
        foreach (int family in new[] { 2, 23 }) // AF_INET, AF_INET6, TCP_TABLE_OWNER_PID_LISTENER
        {
            int length = 0;
            if (GetExtendedTcpTable(null, ref length, false, family, 3, 0) != 122 || length is < 4 or > 1048576)
                throw new IOException("PG_TCP_UNAVAILABLE");
            byte[] table = new byte[length + 4096];
            length = table.Length;
            if (GetExtendedTcpTable(table, ref length, false, family, 3, 0) != 0)
                throw new IOException("PG_TCP_UNAVAILABLE");
            int stride = family == 2 ? 24 : 56, count = BitConverter.ToInt32(table);
            if (count < 0 || count > (table.Length - 4) / stride) throw new IOException("PG_TCP_UNAVAILABLE");
            for (int i = 0; i < count; i++)
            {
                var row = table.AsSpan(4 + i * stride, stride);
                if (BinaryPrimitives.ReadUInt16BigEndian(row[(family == 2 ? 8 : 20)..]) != Port) continue;
                if (expected is null || family != 2 || BitConverter.ToUInt32(row[4..]) != 0x0100007f
                    || BitConverter.ToInt32(row[20..]) != expected || ++found != 1)
                    throw new IOException("PG_PORT_CONFLICT");
            }
        }
        if (expected.HasValue && found != 1) throw new IOException("PG_LISTENER_MISSING");
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicProcess { public IntPtr Exit, Peb, Affinity, Priority, Pid, Parent; }
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(SafeProcessHandle process, int kind, out BasicProcess info, int size, out int returned);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("advapi32.dll")]
    private static extern bool OpenProcessToken(SafeProcessHandle process, TokenAccessLevels access, out SafeAccessTokenHandle token);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out int id);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("iphlpapi.dll")]
    private static extern int GetExtendedTcpTable([Out] byte[]? data, ref int size, bool order, int family, int kind, int reserved);
}
#endif
