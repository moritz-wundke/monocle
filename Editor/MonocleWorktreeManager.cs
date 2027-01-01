using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace MoritzWundke.Monocle.Editor
{
    internal sealed class MonocleGitWorktreeInfo
    {
        public string ProjectRoot;
        public string ProjectRootRealpath;
        public string ProjectRootHash;
        public string MainWorktreePath;
        public string GitDir;
        public string GitCommonDir;
        public string GitBranch;
        public string HeadSha;
        public bool IsLinkedWorktree;
    }

    internal enum MonocleFileDependencyKind
    {
        Internal,
        ExternalShared,
        ExternalEditable,
        BrokenDepth
    }

    internal enum MonocleUwtDiagnosticSeverity
    {
        Ok,
        Info,
        Warning,
        Error
    }

    internal sealed class MonocleClassifiedFileDependency
    {
        public string PackageName;
        public string RawSpec;
        public string RawTarget;
        public string ResolvedPath;
        public string RelativePath;
        public string MainResolvedPath;
        public MonocleFileDependencyKind Kind;
        public bool IsReadOnly;
        public bool SharedAcrossWorktrees;
        public string Reason;
        public string Message;
    }

    internal sealed class MonocleUwtDiagnostic
    {
        public string Code;
        public MonocleUwtDiagnosticSeverity Severity;
        public string Title;
        public string Message;
        public string QuickFixHint;
    }

    /// <summary>
    /// Shared C# implementation of Monocle v0.9.0 canonical <c>projectRootHash</c> computation,
    /// Git worktree topology detection, local <c>file:</c> UPM package classification, <c>unity-worktree-cow</c>
    /// (<c>uwt</c>) discovery / Windows Git-Bash resolution, and <c>UWT001–UWT004</c> diagnostics.
    /// </summary>
    internal static class MonocleWorktreeManager
    {
        internal const string WorktreeSetupHookRelPath = MonocleWorktreeHooks.WorktreeSetupHookRelPath;
        internal const string ClaudeWorktreeCreateHookRelPath = MonocleWorktreeHooks.ClaudeWorktreeCreateHookRelPath;
        internal const string GoldenMetaFileName = "monocle-golden-meta.json";

        // ---------------------------------------------------------------------
        // 1. Canonical Physical Realpath & 16-char SHA-256 projectRootHash
        // ---------------------------------------------------------------------

        internal static string ResolvePhysicalRealpath(string targetPath)
        {
            if (string.IsNullOrWhiteSpace(targetPath)) return string.Empty;

            string abs;
            try
            {
                abs = Path.GetFullPath(targetPath);
            }
            catch
            {
                return targetPath;
            }

            // Walk upward if leaf segments don't exist yet so parent symlinks (e.g. /var -> /private/var) still resolve
            var trailingSegments = new List<string>();
            string current = abs;

            while (!string.IsNullOrEmpty(current))
            {
                if (Directory.Exists(current) || File.Exists(current))
                {
                    string resolved = MonocleWorkspaceSync.IsWindows
                        ? TryResolveWindowsFinalPath(current)
                        : TryResolvePosixRealpath(current);

                    if (!string.IsNullOrEmpty(resolved))
                    {
                        if (trailingSegments.Count == 0)
                        {
                            return MonocleWorkspaceSync.NormalizePath(resolved);
                        }

                        trailingSegments.Reverse();
                        string combined = resolved;
                        foreach (string seg in trailingSegments)
                        {
                            combined = Path.Combine(combined, seg);
                        }
                        return MonocleWorkspaceSync.NormalizePath(combined);
                    }
                    break;
                }

                string name = Path.GetFileName(current);
                string parent = Path.GetDirectoryName(current);
                if (string.IsNullOrEmpty(parent) || string.Equals(parent, current, StringComparison.Ordinal))
                {
                    break;
                }
                if (!string.IsNullOrEmpty(name))
                {
                    trailingSegments.Add(name);
                }
                current = parent;
            }

            return MonocleWorkspaceSync.NormalizePath(abs);
        }

        internal static string FoldAsciiLowercase(string input)
        {
            if (string.IsNullOrEmpty(input)) return string.Empty;
            char[] chars = input.ToCharArray();
            bool modified = false;
            for (int i = 0; i < chars.Length; i++)
            {
                char c = chars[i];
                if (c >= 'A' && c <= 'Z')
                {
                    chars[i] = (char)(c + 32);
                    modified = true;
                }
            }
            return modified ? new string(chars) : input;
        }

        internal static string CanonicalizePathForHash(string physicalPath, string platformOverride = null)
        {
            if (string.IsNullOrEmpty(physicalPath)) return string.Empty;

            string norm = physicalPath.Replace('\\', '/');
            while (norm.Length > 1 && norm[norm.Length - 1] == '/')
            {
                norm = norm.Substring(0, norm.Length - 1);
            }

            bool isCaseInsensitive;
            if (!string.IsNullOrEmpty(platformOverride))
            {
                string p = platformOverride.Trim().ToLowerInvariant();
                isCaseInsensitive = p is "win32" or "windows" or "darwin" or "macos" or "osx";
            }
            else
            {
                isCaseInsensitive = MonocleWorkspaceSync.IsCaseInsensitiveOS;
            }

            return isCaseInsensitive ? FoldAsciiLowercase(norm) : norm;
        }

        internal static string ComputeProjectRootHash(
            string projectRoot,
            string platformOverride = null,
            bool skipRealpath = false)
        {
            if (string.IsNullOrWhiteSpace(projectRoot)) return string.Empty;
            string physical = skipRealpath ? projectRoot : ResolvePhysicalRealpath(projectRoot);
            string canonical = CanonicalizePathForHash(physical, platformOverride);

            using SHA256 sha = SHA256.Create();
            byte[] digest = sha.ComputeHash(Encoding.UTF8.GetBytes(canonical));
            var sb = new StringBuilder(16);
            for (int i = 0; i < 8; i++)
            {
                sb.Append(digest[i].ToString("x2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        private static string TryResolvePosixRealpath(string existingPath)
        {
            if (MonocleWorkspaceSync.IsWindows) return null;

            IntPtr resultPtr = IntPtr.Zero;
            try
            {
                int maxBytes = Encoding.UTF8.GetByteCount(existingPath);
                byte[] utf8Path = new byte[maxBytes + 1];
                Encoding.UTF8.GetBytes(existingPath, 0, existingPath.Length, utf8Path, 0);
                utf8Path[maxBytes] = 0;

                resultPtr = PosixRealpath(utf8Path, IntPtr.Zero);
                if (resultPtr == IntPtr.Zero) return null;

                int len = 0;
                while (Marshal.ReadByte(resultPtr, len) != 0)
                {
                    len++;
                }

                if (len == 0) return null;
                byte[] resolvedBytes = new byte[len];
                Marshal.Copy(resultPtr, resolvedBytes, 0, len);
                return Encoding.UTF8.GetString(resolvedBytes);
            }
            catch
            {
                return null;
            }
            finally
            {
                if (resultPtr != IntPtr.Zero)
                {
                    try { PosixFree(resultPtr); } catch { }
                }
            }
        }

        private static string TryResolveWindowsFinalPath(string existingPath)
        {
            if (!MonocleWorkspaceSync.IsWindows) return null;

            IntPtr handle = InvalidHandleValue;
            try
            {
                handle = Win32CreateFileW(
                    existingPath,
                    dwDesiredAccess: 0,
                    dwShareMode: 0x00000001 | 0x00000002 | 0x00000004, // READ | WRITE | DELETE
                    lpSecurityAttributes: IntPtr.Zero,
                    dwCreationDisposition: 3, // OPEN_EXISTING
                    dwFlagsAndAttributes: 0x02000000, // FILE_FLAG_BACKUP_SEMANTICS
                    hTemplateFile: IntPtr.Zero);

                if (handle == IntPtr.Zero || handle == InvalidHandleValue)
                {
                    return null;
                }

                var sb = new StringBuilder(1024);
                uint len = Win32GetFinalPathNameByHandleW(handle, sb, (uint)sb.Capacity, 0);
                if (len == 0) return null;
                if (len >= sb.Capacity)
                {
                    sb = new StringBuilder((int)len + 2);
                    len = Win32GetFinalPathNameByHandleW(handle, sb, (uint)sb.Capacity, 0);
                    if (len == 0 || len >= sb.Capacity) return null;
                }

                string raw = sb.ToString();
                if (raw.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
                {
                    return @"\\" + raw.Substring(8);
                }
                if (raw.StartsWith(@"\\?\", StringComparison.OrdinalIgnoreCase))
                {
                    return raw.Substring(4);
                }
                return raw;
            }
            catch
            {
                return null;
            }
            finally
            {
                if (handle != IntPtr.Zero && handle != InvalidHandleValue)
                {
                    try { Win32CloseHandle(handle); } catch { }
                }
            }
        }

        private static readonly IntPtr InvalidHandleValue = new IntPtr(-1);

        [DllImport("libc", EntryPoint = "realpath", SetLastError = true)]
        private static extern IntPtr PosixRealpath(byte[] path, IntPtr resolvedPath);

        [DllImport("libc", EntryPoint = "free")]
        private static extern void PosixFree(IntPtr ptr);

        [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr Win32CreateFileW(
            string lpFileName,
            uint dwDesiredAccess,
            uint dwShareMode,
            IntPtr lpSecurityAttributes,
            uint dwCreationDisposition,
            uint dwFlagsAndAttributes,
            IntPtr hTemplateFile);

        [DllImport("kernel32.dll", EntryPoint = "GetFinalPathNameByHandleW", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint Win32GetFinalPathNameByHandleW(
            IntPtr hFile,
            StringBuilder lpszFilePath,
            uint cchFilePath,
            uint dwFlags);

        [DllImport("kernel32.dll", EntryPoint = "CloseHandle", SetLastError = true)]
        private static extern bool Win32CloseHandle(IntPtr hObject);

        // ---------------------------------------------------------------------
        // 2. Fast Pure-Filesystem Git Worktree Inspection
        // ---------------------------------------------------------------------

        internal static MonocleGitWorktreeInfo InspectGitWorktree(string projectRoot)
        {
            string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            string realRoot = ResolvePhysicalRealpath(normRoot);
            string hash = ComputeProjectRootHash(normRoot);

            var info = new MonocleGitWorktreeInfo
            {
                ProjectRoot = normRoot,
                ProjectRootRealpath = realRoot,
                ProjectRootHash = hash,
                MainWorktreePath = realRoot,
                IsLinkedWorktree = false
            };

            try
            {
                string dotGit = Path.Combine(normRoot, ".git");
                string gitDir = null;
                bool dotGitIsFile = false;

                if (Directory.Exists(dotGit))
                {
                    gitDir = MonocleWorkspaceSync.NormalizePath(dotGit);
                }
                else if (File.Exists(dotGit))
                {
                    dotGitIsFile = true;
                    foreach (string rawLine in File.ReadLines(dotGit, Encoding.UTF8))
                    {
                        string trimmed = rawLine.Trim();
                        if (!trimmed.StartsWith("gitdir:", StringComparison.OrdinalIgnoreCase)) continue;
                        string rawTarget = trimmed.Substring("gitdir:".Length).Trim();
                        if (!string.IsNullOrEmpty(rawTarget))
                        {
                            string adjusted = rawTarget
                                .Replace('\\', Path.DirectorySeparatorChar)
                                .Replace('/', Path.DirectorySeparatorChar);
                            gitDir = MonocleWorkspaceSync.NormalizePath(
                                Path.IsPathRooted(adjusted)
                                    ? Path.GetFullPath(adjusted)
                                    : Path.GetFullPath(Path.Combine(normRoot, adjusted)));
                        }
                        break;
                    }
                }

                if (string.IsNullOrEmpty(gitDir) || !Directory.Exists(gitDir))
                {
                    return info;
                }

                string commonDir = gitDir;
                string commonDirFile = Path.Combine(gitDir, "commondir");
                if (File.Exists(commonDirFile))
                {
                    string relCommon = File.ReadAllText(commonDirFile, Encoding.UTF8).Trim();
                    if (!string.IsNullOrEmpty(relCommon))
                    {
                        string adjusted = relCommon
                            .Replace('\\', Path.DirectorySeparatorChar)
                            .Replace('/', Path.DirectorySeparatorChar);
                        string resolvedCommon = Path.IsPathRooted(adjusted)
                            ? Path.GetFullPath(adjusted)
                            : Path.GetFullPath(Path.Combine(gitDir, adjusted));
                        if (Directory.Exists(resolvedCommon))
                        {
                            commonDir = MonocleWorkspaceSync.NormalizePath(resolvedCommon);
                        }
                    }
                }

                info.GitDir = gitDir;
                info.GitCommonDir = commonDir;
                info.IsLinkedWorktree = dotGitIsFile ||
                                        !string.Equals(gitDir, commonDir, MonocleWorkspaceSync.PathStringComparison);

                if (string.Equals(Path.GetFileName(commonDir), ".git", StringComparison.OrdinalIgnoreCase))
                {
                    string parent = Path.GetDirectoryName(commonDir);
                    if (!string.IsNullOrEmpty(parent))
                    {
                        info.MainWorktreePath = ResolvePhysicalRealpath(parent);
                    }
                }

                ReadGitHeadAndBranch(gitDir, commonDir, out string branch, out string headSha);
                info.GitBranch = branch;
                info.HeadSha = headSha;
            }
            catch
            {
                // Keep safe defaults
            }

            return info;
        }

        private static void ReadGitHeadAndBranch(
            string gitDir,
            string commonDir,
            out string branch,
            out string headSha)
        {
            branch = null;
            headSha = null;

            try
            {
                string headFile = Path.Combine(gitDir, "HEAD");
                if (!File.Exists(headFile)) return;
                string rawHead = File.ReadAllText(headFile, Encoding.UTF8).Trim();
                if (rawHead.StartsWith("ref:", StringComparison.OrdinalIgnoreCase))
                {
                    string refPath = rawHead.Substring(4).Trim();
                    branch = refPath.StartsWith("refs/heads/", StringComparison.Ordinal)
                        ? refPath.Substring("refs/heads/".Length)
                        : refPath;

                    string osRef = refPath.Replace('/', Path.DirectorySeparatorChar);
                    string localRef = Path.Combine(gitDir, osRef);
                    string commonRef = Path.Combine(commonDir, osRef);
                    if (File.Exists(localRef))
                    {
                        headSha = File.ReadAllText(localRef, Encoding.UTF8).Trim();
                    }
                    else if (File.Exists(commonRef))
                    {
                        headSha = File.ReadAllText(commonRef, Encoding.UTF8).Trim();
                    }
                    else
                    {
                        string packedRefs = Path.Combine(commonDir, "packed-refs");
                        if (File.Exists(packedRefs))
                        {
                            foreach (string line in File.ReadLines(packedRefs, Encoding.UTF8))
                            {
                                if (string.IsNullOrEmpty(line) || line[0] == '#' || line[0] == '^') continue;
                                int sp = line.IndexOf(' ');
                                if (sp > 0 && string.Equals(line.Substring(sp + 1).Trim(), refPath, StringComparison.Ordinal))
                                {
                                    headSha = line.Substring(0, sp).Trim();
                                    break;
                                }
                            }
                        }
                    }
                }
                else if (rawHead.Length >= 7)
                {
                    headSha = rawHead;
                }
            }
            catch
            {
                // Ignore unreadable HEAD
            }
        }

        // ---------------------------------------------------------------------
        // 3. Local file: UPM Dependency Classification for Worktree Safety
        // ---------------------------------------------------------------------

        internal static string SanitizeBranchForFolderName(string branchName)
        {
            if (string.IsNullOrWhiteSpace(branchName)) return "worktree";
            string trimmed = branchName.Trim();
            if (trimmed.StartsWith("refs/heads/", StringComparison.Ordinal))
            {
                trimmed = trimmed.Substring("refs/heads/".Length);
            }

            var sb = new StringBuilder(trimmed.Length);
            bool prevDash = false;
            foreach (char c in trimmed)
            {
                if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-')
                {
                    sb.Append(c);
                    prevDash = c == '-';
                }
                else if (!prevDash)
                {
                    sb.Append('-');
                    prevDash = true;
                }
            }

            string result = sb.ToString().Trim('-', '.');
            return string.IsNullOrEmpty(result) ? "worktree" : result;
        }

        internal static List<MonocleClassifiedFileDependency> ClassifyManifestFileDependencies(
            string targetWorktreePath,
            MonocleGitWorktreeInfo wtInfo,
            string sharedLocalPackagesPolicy)
        {
            var results = new List<MonocleClassifiedFileDependency>();
            if (string.IsNullOrWhiteSpace(targetWorktreePath)) return results;

            string normTarget = MonocleWorkspaceSync.NormalizePath(targetWorktreePath);
            string realTarget = wtInfo?.ProjectRootRealpath ?? ResolvePhysicalRealpath(normTarget);
            string mainRoot = !string.IsNullOrEmpty(wtInfo?.MainWorktreePath)
                ? wtInfo.MainWorktreePath
                : realTarget;
            bool isLinked = wtInfo != null && wtInfo.IsLinkedWorktree;
            bool isWritablePolicy = string.Equals(sharedLocalPackagesPolicy, "writable", StringComparison.OrdinalIgnoreCase);

            string manifestPath = Path.Combine(normTarget, "Packages", "manifest.json");
            if (!File.Exists(manifestPath)) return results;

            Dictionary<string, object> manifest = MonocleWorkspaceSync.LoadExistingJsonObject(manifestPath, backupOnParseError: false);
            if (!manifest.TryGetValue("dependencies", out object depsObj) ||
                depsObj is not Dictionary<string, object> deps)
            {
                return results;
            }

            string packagesDir = Path.Combine(normTarget, "Packages");
            string mainFolderName = Path.GetFileName(mainRoot);
            string branchSlug = SanitizeBranchForFolderName(wtInfo?.GitBranch ?? "feature");
            string recommendedSibling = $"../{mainFolderName}-{branchSlug}";

            foreach (var kv in deps)
            {
                if (kv.Value is not string rawSpec || !rawSpec.StartsWith("file:", StringComparison.Ordinal))
                {
                    continue;
                }

                string rawTarget = rawSpec.Substring("file:".Length).Trim();
                if (string.IsNullOrEmpty(rawTarget)) continue;

                string osAdjusted = rawTarget
                    .Replace('\\', Path.DirectorySeparatorChar)
                    .Replace('/', Path.DirectorySeparatorChar);
                string candidatePath = MonocleWorkspaceSync.NormalizePath(
                    Path.IsPathRooted(osAdjusted)
                        ? Path.GetFullPath(osAdjusted)
                        : Path.GetFullPath(Path.Combine(packagesDir, osAdjusted)));

                if (Directory.Exists(candidatePath))
                {
                    string realCandidate = ResolvePhysicalRealpath(candidatePath);
                    bool insideTarget =
                        MonocleWorkspaceSync.IsSubPathOf(candidatePath, normTarget) ||
                        MonocleWorkspaceSync.IsSubPathOf(realCandidate, realTarget);
                    string relPath = MonocleWorkspaceSync.ToWorkspaceRelativePath(normTarget, candidatePath);

                    if (insideTarget)
                    {
                        results.Add(new MonocleClassifiedFileDependency
                        {
                            PackageName = kv.Key,
                            RawSpec = rawSpec,
                            RawTarget = rawTarget,
                            ResolvedPath = candidatePath,
                            RelativePath = relPath,
                            Kind = MonocleFileDependencyKind.Internal,
                            IsReadOnly = false,
                            SharedAcrossWorktrees = false
                        });
                    }
                    else if (isLinked)
                    {
                        bool readOnly = !isWritablePolicy;
                        results.Add(new MonocleClassifiedFileDependency
                        {
                            PackageName = kv.Key,
                            RawSpec = rawSpec,
                            RawTarget = rawTarget,
                            ResolvedPath = candidatePath,
                            RelativePath = relPath,
                            Kind = MonocleFileDependencyKind.ExternalShared,
                            IsReadOnly = readOnly,
                            SharedAcrossWorktrees = true,
                            Reason = readOnly ? "shared-worktree-package" : null
                        });
                    }
                    else
                    {
                        results.Add(new MonocleClassifiedFileDependency
                        {
                            PackageName = kv.Key,
                            RawSpec = rawSpec,
                            RawTarget = rawTarget,
                            ResolvedPath = candidatePath,
                            RelativePath = relPath,
                            Kind = MonocleFileDependencyKind.ExternalEditable,
                            IsReadOnly = false,
                            SharedAcrossWorktrees = false
                        });
                    }
                }
                else
                {
                    string mainCandidate = MonocleWorkspaceSync.NormalizePath(
                        Path.IsPathRooted(osAdjusted)
                            ? Path.GetFullPath(osAdjusted)
                            : Path.GetFullPath(Path.Combine(mainRoot, "Packages", osAdjusted)));
                    bool existsAtMain = !string.Equals(mainRoot, normTarget, MonocleWorkspaceSync.PathStringComparison) &&
                                        Directory.Exists(mainCandidate);

                    results.Add(new MonocleClassifiedFileDependency
                    {
                        PackageName = kv.Key,
                        RawSpec = rawSpec,
                        RawTarget = rawTarget,
                        ResolvedPath = candidatePath,
                        MainResolvedPath = existsAtMain ? mainCandidate : null,
                        Kind = MonocleFileDependencyKind.BrokenDepth,
                        IsReadOnly = true,
                        Message = existsAtMain
                            ? $"Local UPM dependency '{kv.Key}' ('{rawSpec}') resolves from main worktree '{mainRoot}' but fails at '{candidatePath}'. Use a sibling worktree directory such as '{recommendedSibling}'."
                            : $"Local UPM dependency '{kv.Key}' ('{rawSpec}') does not exist at '{candidatePath}'."
                    });
                }
            }

            return results;
        }

        // ---------------------------------------------------------------------
        // 4. uwt Discovery, Windows Git-Bash Resolution & UWT001–UWT004 Doctor
        // ---------------------------------------------------------------------

        internal static string DiscoverUwtScriptPath(string projectRoot, string configuredUwtPath)
        {
            var candidates = new List<string>();
            if (!string.IsNullOrWhiteSpace(configuredUwtPath))
            {
                string trimmed = configuredUwtPath.Trim();
                candidates.Add(Path.IsPathRooted(trimmed)
                    ? trimmed
                    : Path.Combine(projectRoot, trimmed));
            }

            if (!string.IsNullOrWhiteSpace(projectRoot))
            {
                candidates.Add(Path.Combine(projectRoot, ".agents", "skills", "unity-worktree-cow", "scripts", "unity-worktree-cow.sh"));
                candidates.Add(Path.Combine(projectRoot, ".claude", "skills", "unity-worktree-cow", "scripts", "unity-worktree-cow.sh"));
                candidates.Add(Path.Combine(projectRoot, ".github", "skills", "unity-worktree-cow", "scripts", "unity-worktree-cow.sh"));
            }

            // Only resolve bash-executable uwt scripts (never Windows .cmd/.bat wrappers that cannot run under bash.exe)
            string pathUwt = MonocleAgentSync.FindSystemExecutable("uwt") ??
                             MonocleAgentSync.FindSystemExecutable("unity-worktree-cow.sh");
            if (!string.IsNullOrEmpty(pathUwt) &&
                !pathUwt.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) &&
                !pathUwt.EndsWith(".bat", StringComparison.OrdinalIgnoreCase))
            {
                candidates.Add(pathUwt);
            }

            foreach (string candidate in candidates)
            {
                if (!string.IsNullOrWhiteSpace(candidate) && File.Exists(candidate))
                {
                    return MonocleWorkspaceSync.NormalizePath(candidate);
                }
            }

            return null;
        }

        /// <summary>
        /// Resolve shell invocation for executing <c>unity-worktree-cow.sh</c>.
        /// On macOS/Linux, prefers <c>/usr/bin/env bash</c> so Homebrew / PATH Bash 5+ is respected over macOS <c>/bin/bash</c> 3.2.
        /// On Windows, resolves Git Bash via <c>git --exec-path</c> or standard Git for Windows paths
        /// and strictly avoids <c>C:\Windows\System32\bash.exe</c> (WSL), which cannot map Win11 ReFS Dev Drive block-clones.
        /// </summary>
        internal static bool TryResolveUwtBashInvocation(
            out string runnerBinary,
            out string runnerPrefixArg,
            out string displayBashPath)
        {
            runnerBinary = null;
            runnerPrefixArg = string.Empty;
            displayBashPath = null;

            if (!MonocleWorkspaceSync.IsWindows)
            {
                string pathBash = MonocleAgentSync.FindSystemExecutable("bash");
                if (string.IsNullOrEmpty(pathBash))
                {
                    foreach (string posixBash in new[] { "/opt/homebrew/bin/bash", "/usr/local/bin/bash", "/usr/bin/bash", "/bin/bash" })
                    {
                        if (File.Exists(posixBash))
                        {
                            pathBash = posixBash;
                            break;
                        }
                    }
                }

                if (string.IsNullOrEmpty(pathBash)) return false;

                displayBashPath = pathBash;
                if (File.Exists("/usr/bin/env"))
                {
                    runnerBinary = "/usr/bin/env";
                    runnerPrefixArg = "bash ";
                }
                else
                {
                    runnerBinary = pathBash;
                    runnerPrefixArg = string.Empty;
                }
                return true;
            }

            string winGitBash = ResolveWindowsGitBashExecutable();
            if (string.IsNullOrEmpty(winGitBash)) return false;

            runnerBinary = winGitBash;
            runnerPrefixArg = string.Empty;
            displayBashPath = winGitBash;
            return true;
        }

        internal static string ResolveBashExecutable()
        {
            return TryResolveUwtBashInvocation(out _, out _, out string display) ? display : null;
        }

        private static string ResolveWindowsGitBashExecutable()
        {

            // Windows: resolve Git Bash via `git --exec-path`
            string gitExe = MonocleAgentSync.FindSystemExecutable("git.exe") ?? "git";
            if (TryRunShortProcess(gitExe, "--exec-path", null, 3000, out string execPathOut, out _) == 0 &&
                !string.IsNullOrWhiteSpace(execPathOut))
            {
                string execDir = execPathOut.Trim().Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)[0].Trim();
                DirectoryInfo curr = Directory.Exists(execDir) ? new DirectoryInfo(execDir) : null;
                for (int depth = 0; depth < 5 && curr != null; depth++)
                {
                    foreach (string rel in new[] { Path.Combine("bin", "bash.exe"), Path.Combine("usr", "bin", "bash.exe") })
                    {
                        string candidate = Path.Combine(curr.FullName, rel);
                        if (File.Exists(candidate) && !IsWslSystem32Bash(candidate))
                        {
                            return MonocleWorkspaceSync.NormalizePath(candidate);
                        }
                    }
                    curr = curr.Parent;
                }
            }

            string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            foreach (string root in new[]
            {
                Path.Combine(progFiles, "Git"),
                Path.Combine(localApp, "Programs", "Git"),
                Path.Combine(home, "scoop", "apps", "git", "current")
            })
            {
                foreach (string rel in new[] { Path.Combine("bin", "bash.exe"), Path.Combine("usr", "bin", "bash.exe") })
                {
                    string candidate = Path.Combine(root, rel);
                    if (File.Exists(candidate) && !IsWslSystem32Bash(candidate))
                    {
                        return MonocleWorkspaceSync.NormalizePath(candidate);
                    }
                }
            }

            return null;
        }

        private static bool IsWslSystem32Bash(string bashPath)
        {
            if (string.IsNullOrEmpty(bashPath)) return false;
            string norm = bashPath.Replace('/', '\\').ToLowerInvariant();
            return norm.EndsWith(@"\windows\system32\bash.exe", StringComparison.Ordinal) ||
                   norm.EndsWith(@"\windows\sysnative\bash.exe", StringComparison.Ordinal);
        }

        internal static bool HasCrLfLineEndings(string filePath)
        {
            try
            {
                if (!File.Exists(filePath)) return false;
                byte[] bytes = File.ReadAllBytes(filePath);
                int limit = Math.Min(bytes.Length, 16384);
                for (int i = 0; i < limit; i++)
                {
                    if (bytes[i] == (byte)'\r') return true;
                }
            }
            catch
            {
                // Ignore read failure
            }
            return false;
        }

        internal static List<MonocleUwtDiagnostic> RunWorktreeDoctor(
            string projectRoot,
            MonocleWorkspaceSync.WorktreesConfig wtConfig,
            Func<string, string> volumeIdProviderOverride = null)
        {
            wtConfig ??= new MonocleWorkspaceSync.WorktreesConfig();
            var diags = new List<MonocleUwtDiagnostic>(4);
            string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            MonocleGitWorktreeInfo wtInfo = InspectGitWorktree(normRoot);
            string mainBase = !string.IsNullOrEmpty(wtInfo.MainWorktreePath) ? wtInfo.MainWorktreePath : normRoot;
            string parentSetting = string.IsNullOrWhiteSpace(wtConfig.defaultParentDir) ? ".." : wtConfig.defaultParentDir.Trim();
            string resolvedParentDir = MonocleWorkspaceSync.NormalizePath(
                Path.IsPathRooted(parentSetting)
                    ? Path.GetFullPath(parentSetting)
                    : Path.GetFullPath(Path.Combine(mainBase, parentSetting)));
            string existingParentTarget = FindNearestExistingDirectory(resolvedParentDir);

            // UWT001: uwt Skill & Bash Runtime
            string uwtScript = DiscoverUwtScriptPath(normRoot, wtConfig.uwtScriptPath);
            bool hasBash = TryResolveUwtBashInvocation(
                out string bashRunner,
                out string bashPrefixArg,
                out string bashBin);
            if (string.IsNullOrEmpty(uwtScript))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT001",
                    Severity = MonocleUwtDiagnosticSeverity.Info,
                    Title = "uwt Skill & Bash Runtime",
                    Message = "unity-worktree-cow ('unity-worktree-cow.sh') is not installed in .agents/skills/ or PATH.",
                    QuickFixHint = "Run 'Monocle: Install unity-worktree-cow Skill' (npx -y skills add Unity-Technologies/unity-worktree-cow)."
                });
            }
            else if (!hasBash || string.IsNullOrEmpty(bashBin))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT001",
                    Severity = MonocleUwtDiagnosticSeverity.Error,
                    Title = "uwt Skill & Bash Runtime",
                    Message = MonocleWorkspaceSync.IsWindows
                        ? $"Found uwt at '{uwtScript}', but Git Bash was not found (WSL C:\\Windows\\System32\\bash.exe is excluded for ReFS Dev Drive compatibility)."
                        : $"Found uwt at '{uwtScript}', but 'bash' executable was not found.",
                    QuickFixHint = MonocleWorkspaceSync.IsWindows
                        ? "Install Git for Windows so Git Bash (<Git>\\bin\\bash.exe) is available."
                        : "Install bash."
                });
            }
            else if (HasCrLfLineEndings(uwtScript))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT001",
                    Severity = MonocleUwtDiagnosticSeverity.Warning,
                    Title = "uwt Skill & Bash Runtime",
                    Message = $"uwt script '{uwtScript}' contains CRLF line endings which will break bash execution.",
                    QuickFixHint = "Normalize line endings to LF and add '*.sh text eol=lf' to .gitattributes."
                });
            }
            else
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT001",
                    Severity = MonocleUwtDiagnosticSeverity.Ok,
                    Title = "uwt Skill & Bash Runtime",
                    Message = $"uwt ready at '{uwtScript}' (bash: '{bashBin}')."
                });
            }

            // UWT002: CoW Filesystem Support (`uwt doctor` + same-volume & defaultParentDir CoW verification)
            string platformReq = MonocleWorkspaceSync.IsWindows
                ? "Requires Windows 11 24H2+ ReFS Dev Drive (with deduplication disabled) on the same volume."
                : MonocleWorkspaceSync.IsMacOS
                    ? "Requires APFS on the same volume."
                    : "Requires btrfs, XFS (reflink=1), or ZFS (2.2+) on the same filesystem mount.";

            if (ArePathsOnDifferentVolumes(mainBase, existingParentTarget, volumeIdProviderOverride))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT002",
                    Severity = MonocleUwtDiagnosticSeverity.Error,
                    Title = "Copy-on-Write Filesystem Support",
                    Message = $"Main repository ('{mainBase}') and defaultParentDir ('{resolvedParentDir}') are on different filesystem volumes. Copy-on-Write block cloning requires both paths on the same volume. {platformReq}"
                });
            }
            else if (!string.IsNullOrEmpty(uwtScript) && hasBash && !HasCrLfLineEndings(uwtScript))
            {
                int rc = TryRunShortProcess(
                    bashRunner,
                    $"{bashPrefixArg}\"{uwtScript}\" doctor",
                    mainBase,
                    timeoutMs: 8000,
                    out string docOut,
                    out string docErr);

                if (rc == 0)
                {
                    bool parentCowUnsupported = false;
                    if (!string.IsNullOrEmpty(existingParentTarget) &&
                        !string.Equals(existingParentTarget, mainBase, MonocleWorkspaceSync.PathStringComparison))
                    {
                        bool mainCowOk = ProbeNativeCowCloneSupport(mainBase, out bool mainApplicable);
                        if (mainApplicable && mainCowOk)
                        {
                            bool parentCowOk = ProbeNativeCowCloneSupport(existingParentTarget, out bool parentApplicable);
                            if (parentApplicable && !parentCowOk)
                            {
                                parentCowUnsupported = true;
                            }
                        }
                    }

                    if (parentCowUnsupported)
                    {
                        diags.Add(new MonocleUwtDiagnostic
                        {
                            Code = "UWT002",
                            Severity = MonocleUwtDiagnosticSeverity.Warning,
                            Title = "Copy-on-Write Filesystem Support",
                            Message = $"defaultParentDir ('{resolvedParentDir}', probed at '{existingParentTarget}') does not support Copy-on-Write block cloning. {platformReq}"
                        });
                    }
                    else
                    {
                        diags.Add(new MonocleUwtDiagnostic
                        {
                            Code = "UWT002",
                            Severity = MonocleUwtDiagnosticSeverity.Ok,
                            Title = "Copy-on-Write Filesystem Support",
                            Message = $"CoW block-cloning verified by 'uwt doctor' on '{mainBase}' and '{resolvedParentDir}'."
                        });
                    }
                }
                else
                {
                    string detail = (docErr ?? docOut ?? string.Empty).Trim();
                    diags.Add(new MonocleUwtDiagnostic
                    {
                        Code = "UWT002",
                        Severity = MonocleUwtDiagnosticSeverity.Warning,
                        Title = "Copy-on-Write Filesystem Support",
                        Message = $"'uwt doctor' failed (exit {rc}). {platformReq}{(string.IsNullOrEmpty(detail) ? string.Empty : $" [{FirstLine(detail)}]")}"
                    });
                }
            }
            else
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT002",
                    Severity = MonocleUwtDiagnosticSeverity.Info,
                    Title = "Copy-on-Write Filesystem Support",
                    Message = "Skipped 'uwt doctor' until UWT001 (unity-worktree-cow skill & bash) is configured."
                });
            }

            // UWT003: Golden Snapshot Presence & Drift (.git/uwt/golden)
            string commonGit = wtInfo.GitCommonDir;
            if (string.IsNullOrEmpty(commonGit))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT003",
                    Severity = MonocleUwtDiagnosticSeverity.Info,
                    Title = "Golden Snapshot Presence & Drift",
                    Message = "Project is not inside a Git repository."
                });
            }
            else
            {
                string goldenDir = Path.Combine(commonGit, "uwt", "golden");
                string metaPath = Path.Combine(commonGit, "uwt", GoldenMetaFileName);
                if (!Directory.Exists(goldenDir))
                {
                    diags.Add(new MonocleUwtDiagnostic
                    {
                        Code = "UWT003",
                        Severity = MonocleUwtDiagnosticSeverity.Info,
                        Title = "Golden Snapshot Presence & Drift",
                        Message = $"Golden Library snapshot not seeded yet ('{goldenDir}' missing).",
                        QuickFixHint = "Run 'Monocle: Refresh Worktree Golden Snapshot (uwt seed)' from your IDE."
                    });
                }
                else
                {
                    Dictionary<string, object> meta = File.Exists(metaPath)
                        ? MonocleWorkspaceSync.LoadExistingJsonObject(metaPath, backupOnParseError: false)
                        : new Dictionary<string, object>();

                    var driftReasons = new List<string>();
                    string currentLockHash = ComputePackagesLockHash(mainBase);
                    string currentVer = ReadProjectVersion(mainBase);
                    string currentBuildTarget = ReadActiveBuildTarget(mainBase);

                    if (meta.TryGetValue("projectVersion", out object pvObj) && pvObj is string pvStr &&
                        !string.IsNullOrEmpty(pvStr) && !string.IsNullOrEmpty(currentVer) &&
                        !string.Equals(pvStr, currentVer, StringComparison.Ordinal))
                    {
                        driftReasons.Add($"Unity version changed ({pvStr} -> {currentVer})");
                    }

                    if (meta.TryGetValue("packagesLockHash", out object plObj) && plObj is string plStr &&
                        !string.IsNullOrEmpty(plStr) && !string.IsNullOrEmpty(currentLockHash) &&
                        !string.Equals(plStr, currentLockHash, StringComparison.OrdinalIgnoreCase))
                    {
                        driftReasons.Add("Packages/packages-lock.json changed");
                    }

                    if (meta.TryGetValue("buildTarget", out object btObj) && btObj is string btStr &&
                        !string.IsNullOrEmpty(btStr) && !string.IsNullOrEmpty(currentBuildTarget) &&
                        !string.Equals(btStr, currentBuildTarget, StringComparison.OrdinalIgnoreCase))
                    {
                        driftReasons.Add($"BuildTarget changed ({btStr} -> {currentBuildTarget})");
                    }

                    if (meta.TryGetValue("headSha", out object shaObj) && shaObj is string seededSha &&
                        !string.IsNullOrEmpty(seededSha) && !string.IsNullOrEmpty(wtInfo.HeadSha) &&
                        !string.Equals(seededSha, wtInfo.HeadSha, StringComparison.OrdinalIgnoreCase))
                    {
                        int commitsBehind = CountCommitsBetween(mainBase, seededSha, "HEAD");
                        if (commitsBehind > Math.Max(1, wtConfig.goldenDriftCommitThreshold))
                        {
                            driftReasons.Add($"{commitsBehind} commits behind HEAD (threshold: {wtConfig.goldenDriftCommitThreshold})");
                        }
                    }

                    if (driftReasons.Count > 0)
                    {
                        diags.Add(new MonocleUwtDiagnostic
                        {
                            Code = "UWT003",
                            Severity = MonocleUwtDiagnosticSeverity.Warning,
                            Title = "Golden Snapshot Presence & Drift",
                            Message = $"Golden snapshot at '{goldenDir}' has drifted: {string.Join("; ", driftReasons)}.",
                            QuickFixHint = "Run 'Monocle: Refresh Worktree Golden Snapshot (uwt seed)'."
                        });
                    }
                    else
                    {
                        diags.Add(new MonocleUwtDiagnostic
                        {
                            Code = "UWT003",
                            Severity = MonocleUwtDiagnosticSeverity.Ok,
                            Title = "Golden Snapshot Presence & Drift",
                            Message = $"Golden Library snapshot present at '{goldenDir}' and up to date."
                        });
                    }
                }
            }

            // UWT004: Local file: UPM Relative Offset Compatibility
            string simulatedWtPackagesDir = Path.Combine(resolvedParentDir, $"{Path.GetFileName(mainBase)}-wt-check", "Packages");

            var brokenOffsets = new List<string>();
            string manifestPath = Path.Combine(mainBase, "Packages", "manifest.json");
            if (File.Exists(manifestPath))
            {
                Dictionary<string, object> manifest = MonocleWorkspaceSync.LoadExistingJsonObject(manifestPath, backupOnParseError: false);
                if (manifest.TryGetValue("dependencies", out object depsObj) && depsObj is Dictionary<string, object> deps)
                {
                    foreach (var kv in deps)
                    {
                        if (kv.Value is not string spec || !spec.StartsWith("file:", StringComparison.Ordinal)) continue;
                        string rawRel = spec.Substring("file:".Length).Trim();
                        if (string.IsNullOrEmpty(rawRel)) continue;

                        string adjusted = rawRel
                            .Replace('\\', Path.DirectorySeparatorChar)
                            .Replace('/', Path.DirectorySeparatorChar);
                        if (Path.IsPathRooted(adjusted)) continue;

                        string mainResolved = Path.GetFullPath(Path.Combine(mainBase, "Packages", adjusted));
                        if (!Directory.Exists(mainResolved)) continue;

                        // Internal embedded-style relative paths inside repo (e.g. file:./foo or file:../Assets/...) move with the worktree
                        if (MonocleWorkspaceSync.IsSubPathOf(mainResolved, mainBase)) continue;

                        string simulatedResolved = Path.GetFullPath(Path.Combine(simulatedWtPackagesDir, adjusted));
                        if (!string.Equals(
                                MonocleWorkspaceSync.NormalizePath(mainResolved),
                                MonocleWorkspaceSync.NormalizePath(simulatedResolved),
                                MonocleWorkspaceSync.PathStringComparison))
                        {
                            brokenOffsets.Add($"{kv.Key} ({spec})");
                        }
                    }
                }
            }

            if (brokenOffsets.Count > 0)
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT004",
                    Severity = MonocleUwtDiagnosticSeverity.Warning,
                    Title = "Local file: UPM Relative Offset Compatibility",
                    Message = $"defaultParentDir '{parentSetting}' breaks relative local UPM links ({string.Join(", ", brokenOffsets)}) because nesting depth differs from main worktree.",
                    QuickFixHint = "Set worktrees.defaultParentDir to '..' (sibling folders like '../Repo-feat') so relative 'file:../' paths resolve identically."
                });
            }
            else
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT004",
                    Severity = MonocleUwtDiagnosticSeverity.Ok,
                    Title = "Local file: UPM Relative Offset Compatibility",
                    Message = $"defaultParentDir '{parentSetting}' preserves all Packages/manifest.json 'file:' relative offsets."
                });
            }

            return diags;
        }

        internal static string FindNearestExistingDirectory(string targetPath)
        {
            if (string.IsNullOrWhiteSpace(targetPath)) return string.Empty;
            string curr = MonocleWorkspaceSync.NormalizePath(targetPath);
            while (!string.IsNullOrEmpty(curr))
            {
                if (Directory.Exists(curr)) return curr;
                string parent = Path.GetDirectoryName(curr);
                if (string.IsNullOrEmpty(parent) || string.Equals(parent, curr, StringComparison.Ordinal))
                {
                    break;
                }
                curr = parent;
            }
            return MonocleWorkspaceSync.NormalizePath(targetPath);
        }

        internal static bool ArePathsOnDifferentVolumes(
            string pathA,
            string pathB,
            Func<string, string> volumeIdProviderOverride = null)
        {
            if (string.IsNullOrWhiteSpace(pathA) || string.IsNullOrWhiteSpace(pathB)) return false;
            string dirA = FindNearestExistingDirectory(ResolvePhysicalRealpath(pathA));
            string dirB = FindNearestExistingDirectory(ResolvePhysicalRealpath(pathB));
            if (!Directory.Exists(dirA) || !Directory.Exists(dirB)) return false;

            string volA = volumeIdProviderOverride != null ? volumeIdProviderOverride(dirA) : TryGetVolumeDeviceId(dirA);
            string volB = volumeIdProviderOverride != null ? volumeIdProviderOverride(dirB) : TryGetVolumeDeviceId(dirB);
            if (string.IsNullOrEmpty(volA) || string.IsNullOrEmpty(volB)) return false;
            return !string.Equals(volA, volB, StringComparison.OrdinalIgnoreCase);
        }

        private static string TryGetVolumeDeviceId(string existingDir)
        {
            if (string.IsNullOrWhiteSpace(existingDir)) return null;
            if (MonocleWorkspaceSync.IsWindows)
            {
                try
                {
                    return Path.GetPathRoot(existingDir)?.TrimEnd('\\', '/').ToUpperInvariant();
                }
                catch
                {
                    return null;
                }
            }

            string statBin = File.Exists("/usr/bin/stat") ? "/usr/bin/stat" : "stat";
            string statArgs = MonocleWorkspaceSync.IsMacOS
                ? $"-f %d \"{existingDir}\""
                : $"-c %d \"{existingDir}\"";
            if (TryRunShortProcess(statBin, statArgs, existingDir, 2000, out string stdout, out _) == 0 &&
                !string.IsNullOrWhiteSpace(stdout))
            {
                return stdout.Trim();
            }
            return null;
        }

        private static bool ProbeNativeCowCloneSupport(string existingDir, out bool applicable)
        {
            applicable = false;
            if (MonocleWorkspaceSync.IsWindows || string.IsNullOrWhiteSpace(existingDir) || !Directory.Exists(existingDir))
            {
                return false;
            }

            string suffix = Guid.NewGuid().ToString("N").Substring(0, 12);
            string srcFile = Path.Combine(existingDir, $".monocle-cow-src-{suffix}");
            string dstFile = Path.Combine(existingDir, $".monocle-cow-dst-{suffix}");
            try
            {
                File.WriteAllText(srcFile, "cow", Encoding.UTF8);
            }
            catch
            {
                return false;
            }

            applicable = true;
            try
            {
                string cpBin = File.Exists("/bin/cp") ? "/bin/cp" : "cp";
                string cpArgs = MonocleWorkspaceSync.IsMacOS
                    ? $"-c \"{srcFile}\" \"{dstFile}\""
                    : $"--reflink=always \"{srcFile}\" \"{dstFile}\"";
                return TryRunShortProcess(cpBin, cpArgs, existingDir, 3000, out _, out _) == 0;
            }
            finally
            {
                try { if (File.Exists(srcFile)) File.Delete(srcFile); } catch { }
                try { if (File.Exists(dstFile)) File.Delete(dstFile); } catch { }
            }
        }

        internal static string MapUnityBuildTargetId(int id)
        {
            if (id <= 0) return string.Empty;
            return id switch
            {
                2 => "StandaloneOSX",
                4 => "StandaloneOSXIntel",
                5 => "StandaloneWindows",
                9 => "iOS",
                13 => "Android",
                19 => "StandaloneWindows64",
                20 => "WebGL",
                21 => "WSAPlayer",
                24 => "StandaloneLinux64",
                25 => "PS4",
                27 => "StandaloneOSXIntel64",
                31 => "XboxOne",
                37 => "tvOS",
                38 => "Switch",
                44 => "PS5",
                46 => "GameCoreXboxSeries",
                47 => "GameCoreXboxOne",
                48 => "VisionOS",
                _ => $"BuildTarget:{id}"
            };
        }

        internal static string ReadActiveBuildTarget(string projectRoot)
        {
            if (string.IsNullOrWhiteSpace(projectRoot)) return string.Empty;

            foreach (string rel in new[]
            {
                Path.Combine("Library", "EditorUserBuildSettings.asset"),
                Path.Combine("ProjectSettings", "EditorUserBuildSettings.asset")
            })
            {
                string full = Path.Combine(projectRoot, rel);
                if (!File.Exists(full)) continue;
                try
                {
                    foreach (string line in File.ReadLines(full, Encoding.UTF8))
                    {
                        string t = line.Trim();
                        if (!t.StartsWith("m_ActiveBuildTarget:", StringComparison.Ordinal)) continue;
                        string rawVal = t.Substring("m_ActiveBuildTarget:".Length).Trim();
                        if (int.TryParse(rawVal, NumberStyles.Integer, CultureInfo.InvariantCulture, out int targetId))
                        {
                            string mapped = MapUnityBuildTargetId(targetId);
                            if (!string.IsNullOrEmpty(mapped)) return mapped;
                        }
                        break;
                    }
                }
                catch
                {
                    // Ignore unreadable or binary asset
                }
            }

            try
            {
                string liveRoot = MonocleWorkspaceSync.GetProjectRoot();
                if (!string.IsNullOrEmpty(liveRoot) &&
                    string.Equals(
                        MonocleWorkspaceSync.NormalizePath(projectRoot),
                        MonocleWorkspaceSync.NormalizePath(liveRoot),
                        MonocleWorkspaceSync.PathStringComparison))
                {
                    string liveBt = UnityEditor.EditorUserBuildSettings.activeBuildTarget.ToString();
                    if (!string.IsNullOrEmpty(liveBt) &&
                        !string.Equals(liveBt, "NoTarget", StringComparison.OrdinalIgnoreCase) &&
                        !string.Equals(liveBt, "0", StringComparison.Ordinal))
                    {
                        return liveBt;
                    }
                }
            }
            catch
            {
                // Headless / standalone test environment
            }

            return string.Empty;
        }

        internal static string ComputePackagesLockHash(string projectRoot)
        {
            try
            {
                string lockPath = Path.Combine(projectRoot, "Packages", "packages-lock.json");
                if (!File.Exists(lockPath)) return null;
                using SHA256 sha = SHA256.Create();
                byte[] bytes = sha.ComputeHash(File.ReadAllBytes(lockPath));
                var sb = new StringBuilder(16);
                for (int i = 0; i < 8; i++) sb.Append(bytes[i].ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
            catch
            {
                return null;
            }
        }

        private static string ReadProjectVersion(string projectRoot)
        {
            try
            {
                string verPath = Path.Combine(projectRoot, "ProjectSettings", "ProjectVersion.txt");
                if (!File.Exists(verPath)) return null;
                foreach (string line in File.ReadLines(verPath, Encoding.UTF8))
                {
                    string t = line.Trim();
                    if (t.StartsWith("m_EditorVersion:", StringComparison.Ordinal))
                    {
                        return t.Substring("m_EditorVersion:".Length).Trim();
                    }
                }
            }
            catch
            {
                // Ignore
            }
            return null;
        }

        private static int CountCommitsBetween(string projectRoot, string fromSha, string toRef)
        {
            string gitExe = MonocleAgentSync.FindSystemExecutable(MonocleWorkspaceSync.IsWindows ? "git.exe" : "git") ?? "git";
            if (TryRunShortProcess(
                    gitExe,
                    $"-C \"{projectRoot}\" rev-list --count {fromSha}..{toRef}",
                    projectRoot,
                    3000,
                    out string stdout,
                    out _) == 0 &&
                int.TryParse((stdout ?? string.Empty).Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int count))
            {
                return count;
            }
            return 0;
        }

        private static int TryRunShortProcess(
            string binary,
            string arguments,
            string workingDir,
            int timeoutMs,
            out string stdout,
            out string stderr)
        {
            stdout = string.Empty;
            stderr = string.Empty;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = binary,
                    Arguments = arguments,
                    WorkingDirectory = !string.IsNullOrEmpty(workingDir) ? workingDir : string.Empty,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };
                using Process proc = Process.Start(psi);
                if (proc == null) return -1;
                string outTmp = proc.StandardOutput.ReadToEnd();
                string errTmp = proc.StandardError.ReadToEnd();
                if (!proc.WaitForExit(timeoutMs))
                {
                    try { proc.Kill(); } catch { }
                    return -1;
                }
                stdout = outTmp;
                stderr = errTmp;
                return proc.ExitCode;
            }
            catch
            {
                return -1;
            }
        }

        private static string FirstLine(string text)
        {
            if (string.IsNullOrEmpty(text)) return string.Empty;
            int nl = text.IndexOfAny(new[] { '\r', '\n' });
            return nl >= 0 ? text.Substring(0, nl).Trim() : text.Trim();
        }

        /// <summary>
        /// Resolves <c>EditorApplication.applicationPath</c> to an executable binary path.
        /// On macOS, Unity returns the outer <c>.app</c> bundle directory (<c>.../Unity.app</c>),
        /// which must be resolved to <c>.../Unity.app/Contents/MacOS/Unity</c> for detached process spawning.
        /// </summary>
        internal static string ResolveEditorExecutablePath(string rawApplicationPath, bool? isMacOsOverride = null)
        {
            bool isMac = isMacOsOverride ?? MonocleWorkspaceSync.IsMacOS;
            if (!string.IsNullOrWhiteSpace(rawApplicationPath))
            {
                string trimmed = rawApplicationPath.Trim().TrimEnd('/', '\\');
                if (isMac &&
                    (trimmed.EndsWith(".app", StringComparison.OrdinalIgnoreCase) || Directory.Exists(trimmed)))
                {
                    string macBinary = trimmed.Replace('\\', '/') + "/Contents/MacOS/Unity";
                    if (isMacOsOverride.HasValue || File.Exists(macBinary) || trimmed.EndsWith(".app", StringComparison.OrdinalIgnoreCase))
                    {
                        return macBinary;
                    }
                }

                return trimmed;
            }

            try
            {
                string procFile = Process.GetCurrentProcess().MainModule?.FileName;
                if (!string.IsNullOrWhiteSpace(procFile) &&
                    procFile.IndexOf("Unity", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return procFile;
                }
            }
            catch
            {
                // Ignore restricted MainModule access
            }

            return string.Empty;
        }

        // ---------------------------------------------------------------------
        // 5. Forwarding Delegation to MonocleWorktreeHooks
        // ---------------------------------------------------------------------

        internal static string BuildWorktreeSetupHookScript() =>
            MonocleWorktreeHooks.BuildWorktreeSetupHookScript();

        internal static string BuildClaudeWorktreeCreateHookScript() =>
            MonocleWorktreeHooks.BuildClaudeWorktreeCreateHookScript();

        internal static List<string> SyncWorktreeAgentHooks(
            string projectRoot,
            MonocleWorkspaceSync.WorktreesConfig wtConfig,
            bool? gitIgnoreGeneratedAdaptersOverride = null) =>
            MonocleWorktreeHooks.SyncWorktreeAgentHooks(projectRoot, wtConfig, gitIgnoreGeneratedAdaptersOverride);
    }
}
