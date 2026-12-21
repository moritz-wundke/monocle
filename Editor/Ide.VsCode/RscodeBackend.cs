using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Unity.CodeEditor;
using UnityEditor;

namespace MoritzWundke.Monocle.Editor.Ide.VsCode
{
    /// <summary>
    /// Full-parity active <see cref="IExternalCodeEditor"/> backend for RSCode (<c>rokartur/rscode</c>).
    /// Claims <c>rscode</c> in Unity's External Tools dropdown, runs <c>monocle-vscode.vsix</c> unmodified
    /// on RSCode's Bun-backed extension host, keeps workspace launch/settings at the <c>.code-workspace</c> root,
    /// and targets Open VSX C# / Unity debugging (<c>"type": "unity"</c>) rather than proprietary Microsoft C# Dev Kit.
    /// </summary>
    public sealed class RscodeBackend : VsCodeCompatibleBackend
    {
        public override string Id => "rscode";
        public override string DisplayName => "RSCode";
        public override int Priority => 100;

        // Omits CSharpDevKitDiagnostics because RSCode targets Open VSX rather than proprietary Microsoft extensions
        public override MonocleIdeCapabilities Capabilities =>
            MonocleIdeCapabilities.WorkspaceSync |
            MonocleIdeCapabilities.VsixExtension |
            MonocleIdeCapabilities.OpenVsxDiagnostics |
            MonocleIdeCapabilities.ClaimsExternalCodeEditor |
            MonocleIdeCapabilities.CustomSettingsGui |
            MonocleIdeCapabilities.MultiRootCliOpen |
            MonocleIdeCapabilities.McpContextServer;

        public override bool CanHandle(MonocleEditorTarget target) =>
            target.NormalizedBinaryName is "rscode" or "rscode-insiders" or "rscode - insiders";

        public override IEnumerable<CodeEditor.Installation> DiscoverInstallations()
        {
            var results = new List<CodeEditor.Installation>();
            var seen = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

            void TryAdd(string name, string candidatePath, bool isAppBundle = false)
            {
                if (string.IsNullOrWhiteSpace(candidatePath)) return;
                bool exists = isAppBundle ? Directory.Exists(candidatePath) : File.Exists(candidatePath);
                if (!exists) return;
                string norm = MonocleWorkspaceSync.NormalizePath(candidatePath);
                if (seen.Add(norm))
                {
                    results.Add(new CodeEditor.Installation
                    {
                        Name = name,
                        Path = norm
                    });
                }
            }

            if (MonocleWorkspaceSync.IsMacOS)
            {
                string userApps = Path.Combine(home, "Applications");
                TryAdd("RSCode", "/Applications/RSCode.app", isAppBundle: true);
                TryAdd("RSCode", Path.Combine(userApps, "RSCode.app"), isAppBundle: true);
                TryAdd("RSCode Insiders", "/Applications/RSCode - Insiders.app", isAppBundle: true);
                TryAdd("RSCode Insiders", Path.Combine(userApps, "RSCode - Insiders.app"), isAppBundle: true);
                TryAdd("RSCode", "/opt/homebrew/bin/rscode");
                TryAdd("RSCode", "/usr/local/bin/rscode");
                TryAdd("RSCode", Path.Combine(home, ".local", "bin", "rscode"));
            }
            else if (MonocleWorkspaceSync.IsWindows)
            {
                string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                TryAdd("RSCode", Path.Combine(localApp, "Programs", "RSCode", "rscode.exe"));
                TryAdd("RSCode", Path.Combine(progFiles, "RSCode", "rscode.exe"));
                TryAdd("RSCode", Path.Combine(home, "scoop", "apps", "rscode", "current", "rscode.exe"));
                string pathExe = FindOnSystemPath("rscode.exe") ?? FindOnSystemPath("rscode.cmd");
                TryAdd("RSCode", pathExe);
            }
            else
            {
                TryAdd("RSCode", Path.Combine(home, ".local", "bin", "rscode"));
                TryAdd("RSCode", "/usr/bin/rscode");
                TryAdd("RSCode", "/usr/local/bin/rscode");
                TryAdd("RSCode", "/opt/rscode/rscode");
                TryAdd("RSCode", FindOnSystemPath("rscode"));
            }

            return results;
        }

        protected override string ResolvePreferredDebugAdapterType(MonocleEditorTarget target)
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string rscodeExts = Path.Combine(home, ".rscode", "extensions");
            if (Directory.Exists(rscodeExts) &&
                Directory.EnumerateDirectories(rscodeExts, "visualstudiotoolsforunity.vstuc*").Any())
            {
                return "vstuc";
            }

            // RSCode defaults to Open VSX (DotRush / Unity Code debug adapters use "type": "unity")
            return "unity";
        }

        public override void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report)
        {
            base.AppendIdeDiagnostics(target, projectRoot, report);
            report.AppendLine("  - INFO: RSCode mode uses Open VSX diagnostics (proprietary Microsoft C# Dev Kit is NOT required).");

            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string rscodeExts = Path.Combine(home, ".rscode", "extensions");
            if (Directory.Exists(rscodeExts))
            {
                bool hasMonocleExt = Directory.EnumerateDirectories(rscodeExts, "*monocle-vscode*").Any();
                bool hasCSharpExt = Directory.EnumerateDirectories(rscodeExts)
                    .Select(Path.GetFileName)
                    .Any(n => n != null &&
                              (n.IndexOf("dotrush", StringComparison.OrdinalIgnoreCase) >= 0 ||
                               n.IndexOf("csharp", StringComparison.OrdinalIgnoreCase) >= 0 ||
                               n.IndexOf("unity", StringComparison.OrdinalIgnoreCase) >= 0));

                report.AppendLine(hasMonocleExt
                    ? "  - OK: Companion 'monocle-vscode' extension detected in '~/.rscode/extensions'."
                    : "  - INFO: 'monocle-vscode' was not found in '~/.rscode/extensions'. Run 'Assets > Monocle > Install or Update IDE Extension'.");

                report.AppendLine(hasCSharpExt
                    ? "  - OK: Open VSX C# / Unity extension detected in '~/.rscode/extensions'."
                    : "  - INFO: Install an Open VSX C# / Unity extension (e.g. DotRush) in RSCode for C# LSP & F5 debugging.");
            }
        }

        public override void DrawSettingsGui(MonocleEditorTarget target)
        {
            EditorGUILayout.HelpBox(
                "RSCode full-parity mode: syncs <Project>.code-workspace (keeping workspace launch & settings at root for multi-root reliability), runs monocle-vscode unmodified on RSCode's Bun extension host, and configures Open VSX Unity debugging without requiring Microsoft C# Dev Kit.",
                MessageType.None);
        }

        private static string FindOnSystemPath(string executableName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string rawDir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir)) continue;
                try
                {
                    string candidate = Path.Combine(dir, executableName);
                    if (File.Exists(candidate)) return candidate;
                }
                catch
                {
                    // Ignore malformed PATH entries
                }
            }
            return null;
        }
    }
}
