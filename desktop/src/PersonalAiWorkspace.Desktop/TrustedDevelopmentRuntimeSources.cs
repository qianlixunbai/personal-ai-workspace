using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace PersonalAiWorkspace.Desktop;

// Explicitly reviewed local build/toolchain trust, not publisher authentication or Production GO.
internal sealed class TrustedDevelopmentRuntimeSources : IDisposable
{
    internal sealed record Source(string Path, string Sha256);
    internal sealed record Manifest(int Format, string JavaHome, string RuntimeJar, string JnaJar, Source[] Files, string? PostgresHome = null);
    private readonly List<IDisposable> pins = new();
    internal string Java { get; private set; } = "";
    internal string Jar { get; private set; } = "";
    internal string JarSha256 { get; private set; } = "";
    internal string JnaJar { get; private set; } = "";
    private string? PostgresHome { get; set; }
    internal string PostgresBin => Path.Combine(PostgresHome ?? throw new IOException("PostgreSQL runtime unavailable"), "bin");
    internal static TrustedDevelopmentRuntimeSources Open(bool withPostgres = false)
    {
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
        var result = new TrustedDevelopmentRuntimeSources();
        try
        {
            using var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("TrustedDevelopmentRuntimeSources")
                ?? throw new IOException("Explicit reviewed development build required");
            if (resource.Length > 262144) throw new IOException();
            var manifest = JsonSerializer.Deserialize<Manifest>(resource, new JsonSerializerOptions
                { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow }) ?? throw new IOException();
            if (manifest.Format is not (2 or 3) || manifest.Files.Length is < 5 or > 2048) throw new IOException();
            if (manifest.Format == 3)
            {
                // Only this opt-in Debug build accepts bundled sources. The expected hashes
                // remain embedded in Desktop, never read from a sidecar or command line.
                if (manifest.JavaHome != "runtime/java" || manifest.RuntimeJar != "runtime/personal-ai-workspace.jar"
                    || manifest.JnaJar != "runtime/jna-5.17.0.jar"
                    || manifest.PostgresHome is not (null or "runtime/postgres/17.12")) throw new IOException();
                string Resolve(string path)
                {
                    if (!System.Text.RegularExpressions.Regex.IsMatch(path, @"\Aruntime/[A-Za-z0-9_./+-]+\z")
                        || path.Split('/').Any(p => p is "" or "." or "..")) throw new IOException();
                    return Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, path.Replace('/', Path.DirectorySeparatorChar)));
                }
                manifest = manifest with { JavaHome = Resolve(manifest.JavaHome), RuntimeJar = Resolve(manifest.RuntimeJar),
                    PostgresHome = manifest.PostgresHome is null ? null : Resolve(manifest.PostgresHome),
                    JnaJar = Resolve(manifest.JnaJar), Files = manifest.Files.Select(f => f with { Path = Resolve(f.Path) }).ToArray() };
            }
            result.Java = Path.Combine(manifest.JavaHome, "bin", "java.exe"); result.Jar = manifest.RuntimeJar; result.JnaJar = manifest.JnaJar;
            if (!manifest.Files.Any(f => f.Path == result.Java) || !manifest.Files.Any(f => f.Path == result.Jar)
                || !manifest.Files.Any(f => f.Path == result.JnaJar) || Path.GetFileName(result.JnaJar) != "jna-5.17.0.jar"
                || !manifest.Files.Any(f => f.Path == Path.Combine(manifest.JavaHome, "lib", "modules"))
                || !manifest.Files.Any(f => f.Path == Path.Combine(manifest.JavaHome, "release"))
                || !manifest.Files.Any(f => f.Path == Path.Combine(manifest.JavaHome, "bin", "server", "jvm.dll"))
                || manifest.Files.Select(f => f.Path).Distinct(StringComparer.OrdinalIgnoreCase).Count() != manifest.Files.Length)
                throw new IOException();
            var postgresFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            // SQLite and legacy Profiles do not load or depend on optional maintenance binaries.
            if (withPostgres && manifest.PostgresHome is null) throw new IOException("PG_COMPONENTS_MISSING");
            if (withPostgres && manifest.PostgresHome is { } pg)
            {
                // Pin the executable, DLL and initdb input directory chains before opening their files.
                foreach (string folder in new[] { "bin", "lib", Path.Combine("share", "extension") })
                    result.pins.Add(WindowsSecurity.WindowsProfileSecurity.HoldDirectories(Path.Combine(pg, folder)));
            }
            foreach (var source in manifest.Files)
            {
                bool postgres = manifest.PostgresHome != null && source.Path.StartsWith(manifest.PostgresHome + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
                if (postgres && !withPostgres) continue;
                if (!Path.IsPathFullyQualified(source.Path) || source.Path.StartsWith("\\\\", StringComparison.Ordinal)
                    || Path.GetFullPath(source.Path) != source.Path || source.Sha256.Length != 64
                    || !postgres && source.Path != result.Jar && source.Path != result.JnaJar && !source.Path.StartsWith(manifest.JavaHome + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new IOException();
                for (string? part = source.Path; part is not null; part = Path.GetDirectoryName(part))
                    if ((File.GetAttributes(part) & FileAttributes.ReparsePoint) != 0) throw new IOException();
                var pin = new FileStream(source.Path, FileMode.Open, FileAccess.Read, FileShare.Read);
                result.pins.Add(pin);
                if (!Convert.ToHexString(SHA256.HashData(pin)).Equals(source.Sha256, StringComparison.OrdinalIgnoreCase)) throw new IOException();
                if (source.Path == result.Jar) result.JarSha256 = source.Sha256.ToLowerInvariant();
                if (postgres) postgresFiles.Add(source.Path);
            }
            if (withPostgres && manifest.PostgresHome is { } home)
            {
                // An extra DLL or extension next to the pinned files must not enter the loader search path.
                foreach (string exe in new[] { "initdb.exe", "postgres.exe", "pg_ctl.exe", "pg_controldata.exe" })
                    if (!postgresFiles.Contains(Path.Combine(home, "bin", exe))) throw new IOException();
                using var user = System.Security.Principal.WindowsIdentity.GetCurrent(System.Security.Principal.TokenAccessLevels.Query);
                void VerifyTree(string directory)
                {
                    // File pins prevent replacement but do not stop a foreign account adding
                    // a loader candidate. Check inherited rules in memory, never repair them.
                    var security = new DirectoryInfo(directory).GetAccessControl();
                    security.SetAccessRuleProtection(true, true);
                    WindowsSecurity.WindowsProfileSecurity.ValidatePrivate(security, user.User!, directory: true);
                    foreach (var entry in Directory.EnumerateFileSystemEntries(directory))
                    {
                        var attributes = File.GetAttributes(entry);
                        if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException();
                        if ((attributes & FileAttributes.Directory) != 0) VerifyTree(entry);
                        else if (!postgresFiles.Remove(entry)) throw new IOException();
                    }
                }
                VerifyTree(home);
                if (postgresFiles.Count != 0) throw new IOException();
                result.PostgresHome = home;
            }
            string release = File.ReadAllText(Path.Combine(manifest.JavaHome, "release"));
            if (!release.Contains("JAVA_VERSION=\"21.", StringComparison.Ordinal) && !release.Contains("JAVA_VERSION=\"21\"", StringComparison.Ordinal)) throw new IOException();
            return result;
        }
        catch { result.Dispose(); throw; }
#else
        throw new IOException("Development-only runtime owner unavailable");
#endif
    }
#if MMF3_PROFILE_ACCEPTANCE && DEBUG
    internal ProcessStartInfo StartInfo(Mmf3AcceptanceLaunch profile, bool databaseSetup = false, bool financeSetup = false,
        bool recoveryInspection = false, bool maintenanceOwner = false, bool maintenanceRuntime = false, bool maintenanceInspection = false, bool maintenanceRestart = false,
        bool ownedLifecycle = false)
    {
        if ((databaseSetup ? 1 : 0) + (financeSetup ? 1 : 0) + (recoveryInspection ? 1 : 0)
            + (maintenanceOwner ? 1 : 0) + (maintenanceRuntime ? 1 : 0) + (maintenanceInspection ? 1 : 0) + (maintenanceRestart ? 1 : 0)
            + (ownedLifecycle ? 1 : 0) > 1) throw new IOException();
        profile.Validate(); Mmf3ProfileNative.Verify(profile);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            string key = ((string)entry.Key).ToUpperInvariant();
            if (key is "JAVA_TOOL_OPTIONS" or "_JAVA_OPTIONS" or "JDK_JAVA_OPTIONS"
                || new[] { "DOTNET_", "COREHOST_", "COMPLUS_", "COR_", "SPRING_", "WORKSPACE_", "SERVER_" }.Any(key.StartsWith))
                throw new IOException();
        }
        var start = new ProcessStartInfo(Java) { UseShellExecute = false, CreateNoWindow = true,
            WorkingDirectory = profile.Root, RedirectStandardOutput = true, RedirectStandardError = true,
            RedirectStandardInput = ownedLifecycle || databaseSetup || financeSetup || recoveryInspection || maintenanceOwner || maintenanceRuntime || maintenanceInspection || maintenanceRestart || profile.RecoveryActivation is not null };
        if(profile.RecoveryActivation is not null)
        {
            if(ownedLifecycle||databaseSetup||financeSetup||recoveryInspection||maintenanceOwner||maintenanceRuntime||maintenanceInspection||maintenanceRestart)throw new IOException();
            start.ArgumentList.Add("-Xmx384m");start.ArgumentList.Add("-XX:ActiveProcessorCount=2");
        }
        if (recoveryInspection) { start.ArgumentList.Add("-Xmx256m"); start.ArgumentList.Add("-XX:ActiveProcessorCount=2"); }
        if(ownedLifecycle||maintenanceOwner||maintenanceRuntime||maintenanceInspection||maintenanceRestart){start.ArgumentList.Add("-Xmx384m");start.ArgumentList.Add("-XX:ActiveProcessorCount=2");}
        string native = Path.Combine(profile.Root, "jna-5.17.0-win32-x86-64"), evidence = Path.Combine(profile.Root, "evidence");
        foreach (string option in new[] { "-Dworkspace.native.development-profile=" + profile.RunId,
            "-Dworkspace.native.bootstrap=" + Mmf3ProfileNative.Helper, "-Djna.boot.library.path=" + native,
            "-Djna.boot.library.name=jnidispatch", "-Djna.nosys=true", "-Djna.noclasspath=true", "-Djna.nounpack=true",
            "-Djava.io.tmpdir=" + evidence, "-Djna.tmpdir=" + evidence, "-jar", Jar }) start.ArgumentList.Add(option);
        if (databaseSetup) start.ArgumentList.Add("--native-database-setup");
        if (financeSetup) start.ArgumentList.Add("--native-finance-setup");
        if (recoveryInspection) start.ArgumentList.Add("--native-profile-recovery-v1");
        if (maintenanceOwner) start.ArgumentList.Add("--native-maintenance-owner-v1");
        if (maintenanceRuntime) start.ArgumentList.Add("--native-maintenance-runtime-v1");
        if (maintenanceInspection) start.ArgumentList.Add("--native-maintenance-inspect-v1");
        if (maintenanceRestart) start.ArgumentList.Add("--native-maintenance-restart-v1");
        if (ownedLifecycle) start.ArgumentList.Add("--native-runtime-lifecycle-v1");
        if(profile.RecoveryActivation is not null)start.ArgumentList.Add("--synthetic-recovery-activation-v1");
        foreach (string option in new[] { "--server.address=127.0.0.1", maintenanceRuntime || ownedLifecycle ? "--server.port=0" : "--server.port=18765", "--workspace.security.token-file=" + profile.TokenFile,
            "--workspace.data-directory=" + Path.Combine(profile.Root, "data"), "--workspace.model-state-directory=" + Path.Combine(profile.Root, "model-state") })
            start.ArgumentList.Add(option);
        return start;
    }
#endif
    public void Dispose() { foreach (var pin in pins) pin.Dispose(); pins.Clear(); }
}
