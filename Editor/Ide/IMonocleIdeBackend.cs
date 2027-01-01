using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.CompilerServices;
using System.Text;
using Unity.CodeEditor;

[assembly: InternalsVisibleTo("MoritzWundke.Monocle.Editor.Ide.VsCode")]
[assembly: InternalsVisibleTo("MoritzWundke.Monocle.Editor.Ide.Zed")]
[assembly: InternalsVisibleTo("MoritzWundke.Monocle.Editor.Testing")]
[assembly: InternalsVisibleTo("MoritzWundke.Monocle.Editor.Tests")]

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Feature flags advertised by an <see cref="IMonocleIdeBackend"/> module.
    /// Used by Monocle menus, settings UI, diagnostics, and <see cref="MonocleExternalCodeEditor"/>.
    /// </summary>
    [Flags]
    public enum MonocleIdeCapabilities
    {
        None = 0,
        WorkspaceSync = 1 << 0,
        VsixExtension = 1 << 1,
        CSharpDevKitDiagnostics = 1 << 2,
        OpenVsxDiagnostics = 1 << 3,
        ClaimsExternalCodeEditor = 1 << 4,
        CustomSettingsGui = 1 << 5,
        MultiRootCliOpen = 1 << 6,
        McpContextServer = 1 << 7,
        CompanionExtension = 1 << 8
    }

    /// <summary>
    /// Normalized descriptor for the External Script Editor currently configured in Unity.
    /// Handles macOS outer <c>.app</c> bundles, inner <c>.app/Contents/...</c> binaries, Windows <c>.exe</c>/<c>.cmd</c>, and Linux executables.
    /// </summary>
    public readonly struct MonocleEditorTarget : IEquatable<MonocleEditorTarget>
    {
        public string RawInstallationPath { get; }
        public string NormalizedBinaryName { get; }
        public string MacAppBundlePath { get; }
        public bool IsMacAppBundle => !string.IsNullOrEmpty(MacAppBundlePath);
        public bool IsEmpty => string.IsNullOrWhiteSpace(RawInstallationPath);

        public MonocleEditorTarget(
            string rawInstallationPath,
            string normalizedBinaryName,
            string macAppBundlePath = "")
        {
            RawInstallationPath = rawInstallationPath ?? string.Empty;
            NormalizedBinaryName = normalizedBinaryName ?? string.Empty;
            MacAppBundlePath = macAppBundlePath ?? string.Empty;
        }

        public static MonocleEditorTarget FromPath(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath))
            {
                return new MonocleEditorTarget(string.Empty, string.Empty, string.Empty);
            }

            string trimmedQuotes = rawPath.Trim().Trim('"').Trim();
            if (string.IsNullOrWhiteSpace(trimmedQuotes) ||
                string.Equals(trimmedQuotes, "internal", StringComparison.OrdinalIgnoreCase))
            {
                return new MonocleEditorTarget(string.Empty, string.Empty, string.Empty);
            }

            try
            {
                // Normalize slashes in a working copy so Windows & Unix paths parse identically on any host OS
                string unified = trimmedQuotes.Replace('\\', '/').TrimEnd('/');
                if (string.IsNullOrEmpty(unified))
                {
                    return new MonocleEditorTarget(rawPath, string.Empty, string.Empty);
                }

                // 1. Check macOS inner binary paths ("/Applications/Zed.app/Contents/MacOS/cli" -> bundle "/Applications/Zed.app", name "zed")
                int innerAppIdx = unified.IndexOf(".app/", StringComparison.OrdinalIgnoreCase);
                if (innerAppIdx > 0)
                {
                    string bundlePath = unified.Substring(0, innerAppIdx + 4);
                    string bundleLeaf = ExtractLeafNameWithoutExtension(bundlePath).ToLowerInvariant();
                    return new MonocleEditorTarget(trimmedQuotes, bundleLeaf, bundlePath);
                }

                // 2. Check macOS outer bundle paths ("/Applications/RSCode.app" -> bundle "/Applications/RSCode.app", name "rscode")
                if (unified.EndsWith(".app", StringComparison.OrdinalIgnoreCase))
                {
                    string bundleLeaf = ExtractLeafNameWithoutExtension(unified).ToLowerInvariant();
                    return new MonocleEditorTarget(trimmedQuotes, bundleLeaf, unified);
                }

                // 3. Regular executable / CLI script ("rscode.exe", "code.cmd", "/usr/bin/zeditor", "nvim")
                string binaryStem = ExtractLeafNameWithoutExtension(unified).ToLowerInvariant();
                return new MonocleEditorTarget(trimmedQuotes, binaryStem, string.Empty);
            }
            catch
            {
                return new MonocleEditorTarget(trimmedQuotes, string.Empty, string.Empty);
            }
        }

        private static string ExtractLeafNameWithoutExtension(string forwardSlashPath)
        {
            int lastSlash = forwardSlashPath.LastIndexOf('/');
            string fileName = lastSlash >= 0 ? forwardSlashPath.Substring(lastSlash + 1) : forwardSlashPath;
            int lastDot = fileName.LastIndexOf('.');
            return lastDot > 0 ? fileName.Substring(0, lastDot) : fileName;
        }

        public bool Equals(MonocleEditorTarget other) =>
            string.Equals(RawInstallationPath, other.RawInstallationPath, StringComparison.Ordinal) &&
            string.Equals(NormalizedBinaryName, other.NormalizedBinaryName, StringComparison.Ordinal);

        public override bool Equals(object obj) => obj is MonocleEditorTarget other && Equals(other);

        public override int GetHashCode() =>
            HashCode.Combine(
                StringComparer.Ordinal.GetHashCode(RawInstallationPath ?? string.Empty),
                StringComparer.Ordinal.GetHashCode(NormalizedBinaryName ?? string.Empty));
    }

    /// <summary>
    /// Public metadata for a UPM package discovered by Monocle and eligible for IDE workspace mounting.
    /// </summary>
    public sealed class MonocleMountedPackage
    {
        public string Name { get; }
        public string DisplayName { get; }
        public string ResolvedFullPath { get; }
        public string WorkspaceRelativePath { get; }
        public bool IsReadOnly { get; }
        public bool IsDirectDependency { get; }
        public bool IsExternalToProjectRoot { get; }
        public bool IsSharedAcrossWorktrees { get; }

        public MonocleMountedPackage(
            string name,
            string displayName,
            string resolvedFullPath,
            string workspaceRelativePath,
            bool isReadOnly,
            bool isDirectDependency,
            bool isExternalToProjectRoot)
            : this(
                name,
                displayName,
                resolvedFullPath,
                workspaceRelativePath,
                isReadOnly,
                isDirectDependency,
                isExternalToProjectRoot,
                isSharedAcrossWorktrees: false)
        {
        }

        public MonocleMountedPackage(
            string name,
            string displayName,
            string resolvedFullPath,
            string workspaceRelativePath,
            bool isReadOnly,
            bool isDirectDependency,
            bool isExternalToProjectRoot,
            bool isSharedAcrossWorktrees)
        {
            Name = name ?? string.Empty;
            DisplayName = displayName ?? string.Empty;
            ResolvedFullPath = resolvedFullPath ?? string.Empty;
            WorkspaceRelativePath = workspaceRelativePath ?? string.Empty;
            IsReadOnly = isReadOnly;
            IsDirectDependency = isDirectDependency;
            IsExternalToProjectRoot = isExternalToProjectRoot;
            IsSharedAcrossWorktrees = isSharedAcrossWorktrees;
        }
    }

    /// <summary>
    /// Shared Unity project and UPM package topology passed to <see cref="IMonocleIdeBackend.SyncWorkspace"/>.
    /// </summary>
    public sealed class MonocleSyncContext
    {
        public MonocleEditorTarget Target { get; }
        public string ProjectRoot { get; }
        public string ProjectName { get; }
        public string SolutionPath { get; }
        public string SolutionFileName { get; }
        public bool IsManualSync { get; }
        public bool Silent { get; }
        public bool InjectUnityAttachLaunchConfig { get; }
        public bool EnforceReadOnlyPackages { get; }
        public bool RegisterGitRepositories { get; }
        public bool EnableAgentIntegration { get; }
        public bool AutoConfigureMcp { get; }
        public bool IncludeUnityCliMcp { get; }
        public bool ShowLibraryFolder { get; }
        public bool EnableUnityRoslynAnalyzers { get; }
        public bool StyleGuideActive { get; }
        public string McpEntryRelativePath { get; }
        public string UpmIndexRelativePath { get; }
        public IReadOnlyList<MonocleMountedPackage> MountedPackages { get; }
        public IReadOnlyList<string> GitRepositories { get; }

        public MonocleSyncContext(
            MonocleEditorTarget target,
            string projectRoot,
            string projectName,
            string solutionPath,
            string solutionFileName,
            bool isManualSync,
            bool silent,
            bool injectUnityAttachLaunchConfig = true,
            bool enforceReadOnlyPackages = true,
            bool registerGitRepositories = true,
            bool enableAgentIntegration = true,
            bool autoConfigureMcp = true,
            bool includeUnityCliMcp = false,
            string mcpEntryRelativePath = "Library/Monocle/mcp/monocle-mcp.js",
            string upmIndexRelativePath = "Library/Monocle/upm-packages.json",
            IReadOnlyList<MonocleMountedPackage> mountedPackages = null,
            IReadOnlyList<string> gitRepositories = null,
            bool showLibraryFolder = true,
            bool enableUnityRoslynAnalyzers = true,
            bool styleGuideActive = false)
        {
            Target = target;
            ProjectRoot = projectRoot ?? string.Empty;
            ProjectName = !string.IsNullOrEmpty(projectName)
                ? projectName
                : (!string.IsNullOrEmpty(projectRoot) ? Path.GetFileName(projectRoot) : string.Empty);
            SolutionPath = solutionPath ?? string.Empty;
            SolutionFileName = !string.IsNullOrEmpty(solutionFileName)
                ? solutionFileName
                : (!string.IsNullOrEmpty(solutionPath) ? Path.GetFileName(solutionPath) : string.Empty);
            IsManualSync = isManualSync;
            Silent = silent;
            InjectUnityAttachLaunchConfig = injectUnityAttachLaunchConfig;
            EnforceReadOnlyPackages = enforceReadOnlyPackages;
            RegisterGitRepositories = registerGitRepositories;
            EnableAgentIntegration = enableAgentIntegration;
            AutoConfigureMcp = autoConfigureMcp;
            IncludeUnityCliMcp = includeUnityCliMcp;
            ShowLibraryFolder = showLibraryFolder;
            EnableUnityRoslynAnalyzers = enableUnityRoslynAnalyzers;
            StyleGuideActive = styleGuideActive;
            McpEntryRelativePath = mcpEntryRelativePath ?? "Library/Monocle/mcp/monocle-mcp.js";
            UpmIndexRelativePath = upmIndexRelativePath ?? "Library/Monocle/upm-packages.json";
            MountedPackages = mountedPackages ?? Array.Empty<MonocleMountedPackage>();
            GitRepositories = gitRepositories ?? Array.Empty<string>();
        }
    }

    /// <summary>
    /// Implement this interface in any Editor assembly referencing <c>MoritzWundke.Monocle.Editor</c>
    /// with a public or internal parameterless constructor to register a new IDE plugin automatically via <c>TypeCache</c>.
    /// </summary>
    public interface IMonocleIdeBackend
    {
        /// <summary>Stable identifier, e.g. <c>"vscode-compatible"</c>, <c>"rscode"</c>, <c>"zed"</c>.</summary>
        string Id { get; }

        /// <summary>Human-readable label shown in Monocle Preferences, External Tools, and diagnostics.</summary>
        string DisplayName { get; }

        /// <summary>Higher values are evaluated first when matching an editor binary.</summary>
        int Priority { get; }

        MonocleIdeCapabilities Capabilities { get; }

        /// <summary>Returns <c>true</c> if this plugin manages the configured External Script Editor.</summary>
        bool CanHandle(MonocleEditorTarget target);

        /// <summary>
        /// Optional auto-discovery for IDEs lacking an official Unity package
        /// (aggregated by <see cref="MonocleExternalCodeEditor"/> when <see cref="MonocleIdeCapabilities.ClaimsExternalCodeEditor"/> is set).
        /// </summary>
        IEnumerable<CodeEditor.Installation> DiscoverInstallations();

        void OnActivated(MonocleEditorTarget target);
        void OnDeactivated();

        /// <summary>
        /// Synchronize IDE-specific workspace/config files for the project.
        /// Returns <c>true</c> if any IDE file on disk was created or modified.
        /// </summary>
        bool SyncWorkspace(MonocleSyncContext context, out string summaryMessage);

        /// <summary>
        /// Open the project workspace (and optional script at 1-based <paramref name="line"/>/<paramref name="column"/>) in the target IDE.
        /// </summary>
        bool TryOpenProject(MonocleEditorTarget target, string projectRoot, string filePath, int line, int column);

        /// <summary>Package and install the companion extension when <see cref="MonocleIdeCapabilities.VsixExtension"/> is supported.</summary>
        void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot);

        /// <summary>Append IDE-specific diagnostic lines to Monocle's Solution &amp; IDE Diagnostic Report.</summary>
        void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report);

        /// <summary>Render optional IDE-specific IMGUI controls inside Monocle Preferences and External Tools.</summary>
        void DrawSettingsGui(MonocleEditorTarget target);
    }

    /// <summary>
    /// Null-Object fallback active whenever an unsupported editor (Rider, Visual Studio, Vim, Sublime,
    /// or Unity's internal opener) is selected or if a plugin throws during activation.
    /// </summary>
    public sealed class DormantIdeBackend : IMonocleIdeBackend
    {
        public static readonly DormantIdeBackend Instance = new DormantIdeBackend();

        private DormantIdeBackend()
        {
        }

        public string Id => "dormant";
        public string DisplayName => "Dormant (Unsupported Editor)";
        public int Priority => int.MinValue;
        public MonocleIdeCapabilities Capabilities => MonocleIdeCapabilities.None;

        public bool CanHandle(MonocleEditorTarget target) => false;

        public IEnumerable<CodeEditor.Installation> DiscoverInstallations() =>
            Array.Empty<CodeEditor.Installation>();

        public void OnActivated(MonocleEditorTarget target)
        {
        }

        public void OnDeactivated()
        {
        }

        public bool SyncWorkspace(MonocleSyncContext context, out string summaryMessage)
        {
            summaryMessage = "Monocle is dormant (unsupported External Script Editor).";
            return false;
        }

        public bool TryOpenProject(MonocleEditorTarget target, string projectRoot, string filePath, int line, int column) => false;

        public void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot)
        {
        }

        public void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report)
        {
            string editorLabel = target.IsEmpty
                ? "Open by file extension (Unity Internal)"
                : target.RawInstallationPath;
            report?.AppendLine($"  - STATUS: Monocle is PAUSED (Dormant) because External Script Editor is set to '{editorLabel}'.");
            report?.AppendLine("  - INFO: Existing .code-workspace, .vscode/, and .zed/ files are left untouched. Switch External Tools to a supported IDE (VS Code, Cursor, Windsurf, Antigravity, GrokCode, VSCodium, RSCode, Zed, or a custom Monocle IDE plugin) to resume.");
        }

        public void DrawSettingsGui(MonocleEditorTarget target)
        {
        }
    }
}
