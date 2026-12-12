using System.Threading;

namespace PersonalAiWorkspace.Desktop;

// Only the fixed protocol from an owned child can select a cause. No raw text is retained.
internal sealed class RuntimeStartupDiagnostic
{
    private string? failure;
    private int records;
    internal string? Failure => Volatile.Read(ref failure);
    // Unknown remote strings may contain sensitive data even when protocol framing is valid.
    internal static string SafeRawCode(string value) => value is
        "NATIVE_ADMISSION_REJECTED" or "POSTGRESQL_NOT_CONFIGURED" or "CONFIGURATION_UNTRUSTED"
        or "CONFIGURATION_MISSING" or "DATABASE_IDENTITY_MISMATCH" or "HISTORY_MIGRATION_REQUIRED"
        or "CREDENTIAL_UNAVAILABLE" or "CONNECTION_FAILED" or "AUTHENTICATION_FAILED"
        or "SCHEMA_INITIALIZATION_REQUIRED" or "SCHEMA_INCOMPATIBLE" or "ROLE_REJECTED"
        or "RUNTIME_START_FAILED" ? value : "UNRECOGNIZED";

    internal void Accept(string line)
    {
        string? value = line switch
        {
            "WORKSPACE_STARTUP_V1\tNATIVE_ADMISSION_REJECTED" => "ADMISSION_DENIED",
            "WORKSPACE_STARTUP_V1\tPOSTGRESQL_NOT_CONFIGURED" => "POSTGRESQL_NOT_CONFIGURED",
            "WORKSPACE_STARTUP_V1\tCONFIGURATION_MISSING" => "CONFIGURATION_MISSING",
            "WORKSPACE_STARTUP_V1\tDATABASE_IDENTITY_MISMATCH" => "DATABASE_IDENTITY_MISMATCH",
            "WORKSPACE_STARTUP_V1\tHISTORY_MIGRATION_REQUIRED" => "HISTORY_MIGRATION_REQUIRED",
            "WORKSPACE_STARTUP_V1\tCONFIGURATION_UNTRUSTED" => "CONFIGURATION_UNTRUSTED",
            "WORKSPACE_STARTUP_V1\tCREDENTIAL_UNAVAILABLE" => "CREDENTIAL_UNAVAILABLE",
            "WORKSPACE_STARTUP_V1\tCONNECTION_FAILED" => "DATABASE_CONNECTION_FAILED",
            "WORKSPACE_STARTUP_V1\tAUTHENTICATION_FAILED" => "DATABASE_AUTHENTICATION_FAILED",
            "WORKSPACE_STARTUP_V1\tSCHEMA_INCOMPATIBLE" => "SCHEMA_INCOMPATIBLE",
            "WORKSPACE_STARTUP_V1\tSCHEMA_INITIALIZATION_REQUIRED"
                or "WORKSPACE_STARTUP_V1\tROLE_REJECTED" => "SCHEMA_NOT_READY",
            "WORKSPACE_STARTUP_V1\tRUNTIME_START_FAILED" => "STARTUP_CAUSE_UNAVAILABLE",
            _ => null
        };
        if (value is not null)
        {
            if (Interlocked.Increment(ref records) == 1) Volatile.Write(ref failure, value);
            else Volatile.Write(ref failure, "STARTUP_CAUSE_UNAVAILABLE");
        }
    }
}
