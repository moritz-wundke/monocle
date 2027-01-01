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

    internal sealed class MonocleClassifiedFileDependency
    {
        public string PackageName;
        public string RawSpec;
        public string RawTarget;
        public string ResolvedPath;
        public string RelativePath;
        public string MainResolvedPath;
        public string Kind; // "internal", "external-shared", "external-editable", "broken-depth"
        public bool IsReadOnly;
        public bool SharedAcrossWorktrees;
        public string Reason;
        public string Message;
    }

    internal sealed class MonocleUwtDiagnostic
    {
        public string Code;
        public string Severity; // "ok", "info", "warning", "error"
        public string Title;
        public string Message;
        public string QuickFixHint;
    }

    /// <summary>
    /// Shared C# implementation of Monocle v0.9.0 canonical <c>projectRootHash</c> computation,
    /// Git worktree topology detection, local <c>file:</c> UPM package classification, <c>unity-worktree-cow</c>
    /// (<c>uwt</c>) discovery / Windows Git-Bash resolution, <c>UWT001–UWT004</c> diagnostics, and non-destructive
    /// Cursor / Claude Code worktree hook generation.
    /// </summary>
    internal static class MonocleWorktreeManager
    {
        internal const string WorktreeSetupHookRelPath = ".monocle/hooks/worktree-setup.sh";
        internal const string ClaudeWorktreeCreateHookRelPath = ".monocle/hooks/claude-worktree-create.sh";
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
                            Kind = "internal",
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
                            Kind = "external-shared",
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
                            Kind = "external-editable",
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
                        Kind = "broken-depth",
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

            string pathUwt = MonocleAgentSync.FindSystemExecutable(MonocleWorkspaceSync.IsWindows ? "uwt.cmd" : "uwt") ??
                             MonocleAgentSync.FindSystemExecutable("uwt") ??
                             MonocleAgentSync.FindSystemExecutable("unity-worktree-cow.sh");
            if (!string.IsNullOrEmpty(pathUwt))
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
        /// Resolve bash runtime for executing <c>unity-worktree-cow.sh</c>.
        /// On Windows, resolves Git Bash via <c>git --exec-path</c> or standard Git for Windows paths
        /// and strictly avoids <c>C:\Windows\System32\bash.exe</c> (WSL), which cannot map Win11 ReFS Dev Drive block-clones.
        /// </summary>
        internal static string ResolveBashExecutable()
        {
            if (!MonocleWorkspaceSync.IsWindows)
            {
                foreach (string posixBash in new[] { "/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash", "/usr/local/bin/bash" })
                {
                    if (File.Exists(posixBash)) return posixBash;
                }
                return MonocleAgentSync.FindSystemExecutable("bash");
            }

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
            MonocleWorkspaceSync.WorktreesConfig wtConfig)
        {
            wtConfig ??= new MonocleWorkspaceSync.WorktreesConfig();
            var diags = new List<MonocleUwtDiagnostic>(4);
            string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            MonocleGitWorktreeInfo wtInfo = InspectGitWorktree(normRoot);

            // UWT001: uwt Skill & Bash Runtime
            string uwtScript = DiscoverUwtScriptPath(normRoot, wtConfig.uwtScriptPath);
            string bashBin = ResolveBashExecutable();
            if (string.IsNullOrEmpty(uwtScript))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT001",
                    Severity = "info",
                    Title = "uwt Skill & Bash Runtime",
                    Message = "unity-worktree-cow ('unity-worktree-cow.sh') is not installed in .agents/skills/ or PATH.",
                    QuickFixHint = "Run 'Monocle: Install unity-worktree-cow Skill' (npx -y skills add Unity-Technologies/unity-worktree-cow)."
                });
            }
            else if (string.IsNullOrEmpty(bashBin))
            {
                diags.Add(new MonocleUwtDiagnostic
                {
                    Code = "UWT001",
                    Severity = "error",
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
                    Severity = "warning",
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
                    Severity = "ok",
                    Title = "uwt Skill & Bash Runtime",
                    Message = $"uwt ready at '{uwtScript}' (bash: '{bashBin}')."
                });
            }

            // UWT002: CoW Filesystem Support (`uwt doctor`)
            if (!string.IsNullOrEmpty(uwtScript) && !string.IsNullOrEmpty(bashBin) && !HasCrLfLineEndings(uwtScript))
            {
                int rc = TryRunShortProcess(
                    bashBin,
                    $"\"{uwtScript}\" doctor",
                    normRoot,
                    timeoutMs: 8000,
                    out string docOut,
                    out string docErr);

                if (rc == 0)
                {
                    diags.Add(new MonocleUwtDiagnostic
                    {
                        Code = "UWT002",
                        Severity = "ok",
                        Title = "Copy-on-Write Filesystem Support",
                        Message = $"CoW block-cloning verified by 'uwt doctor' on '{normRoot}'."
                    });
                }
                else
                {
                    string platformReq = MonocleWorkspaceSync.IsWindows
                        ? "Requires Windows 11 24H2+ ReFS Dev Drive (with deduplication disabled) on the same volume."
                        : MonocleWorkspaceSync.IsMacOS
                            ? "Requires APFS on the same volume."
                            : "Requires btrfs, XFS (reflink=1), or ZFS (2.2+) on the same filesystem mount.";
                    string detail = (docErr ?? docOut ?? string.Empty).Trim();
                    diags.Add(new MonocleUwtDiagnostic
                    {
                        Code = "UWT002",
                        Severity = "warning",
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
                    Severity = "info",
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
                    Severity = "info",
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
                        Severity = "info",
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
                    string currentLockHash = ComputePackagesLockHash(normRoot);
                    string currentVer = ReadProjectVersion(normRoot);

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

                    if (meta.TryGetValue("headSha", out object shaObj) && shaObj is string seededSha &&
                        !string.IsNullOrEmpty(seededSha) && !string.IsNullOrEmpty(wtInfo.HeadSha) &&
                        !string.Equals(seededSha, wtInfo.HeadSha, StringComparison.OrdinalIgnoreCase))
                    {
                        int commitsBehind = CountCommitsBetween(normRoot, seededSha, "HEAD");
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
                            Severity = "warning",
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
                            Severity = "ok",
                            Title = "Golden Snapshot Presence & Drift",
                            Message = $"Golden Library snapshot present at '{goldenDir}' and up to date."
                        });
                    }
                }
            }

            // UWT004: Local file: UPM Relative Offset Compatibility
            string parentSetting = string.IsNullOrWhiteSpace(wtConfig.defaultParentDir) ? ".." : wtConfig.defaultParentDir.Trim();
            string mainBase = !string.IsNullOrEmpty(wtInfo.MainWorktreePath) ? wtInfo.MainWorktreePath : normRoot;
            string simulatedParent = Path.IsPathRooted(parentSetting)
                ? Path.GetFullPath(parentSetting)
                : Path.GetFullPath(Path.Combine(mainBase, parentSetting));
            string simulatedWtPackagesDir = Path.Combine(simulatedParent, $"{Path.GetFileName(mainBase)}-wt-check", "Packages");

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
                    Severity = "warning",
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
                    Severity = "ok",
                    Title = "Local file: UPM Relative Offset Compatibility",
                    Message = $"defaultParentDir '{parentSetting}' preserves all Packages/manifest.json 'file:' relative offsets."
                });
            }

            return diags;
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

        // ---------------------------------------------------------------------
        // 5. Non-Destructive Agent Hook Sync (Cursor & Claude Code)
        // ---------------------------------------------------------------------

        internal static string BuildWorktreeSetupHookScript()
        {
            return
                "#!/usr/bin/env bash\n" +
                "set -euo pipefail\n" +
                "WT_PATH=\"${1:-$PWD}\"\n\n" +
                "UWT=\"\"\n" +
                "for candidate in \\\n" +
                "  \"$WT_PATH/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$WT_PATH/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$WT_PATH/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\"; do\n" +
                "  if [ -f \"$candidate\" ]; then UWT=\"$candidate\"; break; fi\n" +
                "done\n\n" +
                "if [ -z \"$UWT\" ] && command -v uwt >/dev/null 2>&1; then\n" +
                "  UWT=\"$(command -v uwt)\"\n" +
                "fi\n\n" +
                "if [ -n \"$UWT\" ]; then\n" +
                "  bash \"$UWT\" hydrate \"$WT_PATH\"\n" +
                "fi\n\n" +
                "if [ -f \"$WT_PATH/Library/Monocle/mcp/monocle-mcp.js\" ]; then\n" +
                "  node \"$WT_PATH/Library/Monocle/mcp/monocle-mcp.js\" --worktree-init \"$WT_PATH\" || {\n" +
                "    rc=$?\n" +
                "    [ \"$rc\" -eq 2 ] && exit 0\n" +
                "    exit \"$rc\"\n" +
                "  }\n" +
                "fi\n";
        }

        internal static string BuildClaudeWorktreeCreateHookScript()
        {
            return
                "#!/usr/bin/env bash\n" +
                "# Managed by Monocle (com.moritzwundke.monocle) — Claude Code WorktreeCreate hook\n" +
                "set -euo pipefail\n\n" +
                "STDIN_JSON=\"\"\n" +
                "if [ ! -t 0 ]; then\n" +
                "  STDIN_JSON=\"$(cat)\"\n" +
                "fi\n\n" +
                "WT_NAME=\"${1:-}\"\n" +
                "HOOK_CWD=\"\"\n" +
                "if [ -n \"$STDIN_JSON\" ] && command -v node >/dev/null 2>&1; then\n" +
                "  eval \"$(printf '%s' \"$STDIN_JSON\" | node -e '\n" +
                "    let d = \"\";\n" +
                "    process.stdin.on(\"data\", c => d += c);\n" +
                "    process.stdin.on(\"end\", () => {\n" +
                "      try {\n" +
                "        const j = JSON.parse(d);\n" +
                "        const q = s => String(s || \"\").replace(/\\x27/g, \"\\x27\\\\\\x27\\x27\");\n" +
                "        if (j.name) console.log(\"WT_NAME=\\x27\" + q(j.name) + \"\\x27\");\n" +
                "        if (j.cwd) console.log(\"HOOK_CWD=\\x27\" + q(j.cwd) + \"\\x27\");\n" +
                "      } catch {}\n" +
                "    });\n" +
                "  ')\"\n" +
                "fi\n\n" +
                "if [ -z \"$WT_NAME\" ]; then\n" +
                "  WT_NAME=\"wt-$(date +%s)\"\n" +
                "fi\n\n" +
                "REPO_ROOT=\"${CLAUDE_PROJECT_DIR:-${HOOK_CWD:-$PWD}}\"\n" +
                "REPO_NAME=\"$(basename \"$REPO_ROOT\")\"\n" +
                "SAFE_SLUG=\"$(printf '%s' \"$WT_NAME\" | sed 's|^refs/heads/||; s|[^A-Za-z0-9._-]|-|g; s|--*|-|g; s|^-||; s|-$||')\"\n" +
                "[ -z \"$SAFE_SLUG\" ] && SAFE_SLUG=\"worktree\"\n\n" +
                "PARENT_DIR=\"..\"\n" +
                "CONFIGURED_UWT=\"\"\n" +
                "if [ -f \"$REPO_ROOT/ProjectSettings/Monocle.json\" ] && command -v node >/dev/null 2>&1; then\n" +
                "  eval \"$(node -e '\n" +
                "    const fs = require(\"fs\");\n" +
                "    try {\n" +
                "      const cfg = JSON.parse(fs.readFileSync(process.argv[1], \"utf8\"));\n" +
                "      const wt = (cfg && cfg.worktrees) || {};\n" +
                "      const q = s => String(s || \"\").replace(/\\x27/g, \"\\x27\\\\\\x27\\x27\");\n" +
                "      if (wt.defaultParentDir) console.log(\"PARENT_DIR=\\x27\" + q(wt.defaultParentDir) + \"\\x27\");\n" +
                "      if (wt.uwtScriptPath) console.log(\"CONFIGURED_UWT=\\x27\" + q(wt.uwtScriptPath) + \"\\x27\");\n" +
                "    } catch {}\n" +
                "  ' \"$REPO_ROOT/ProjectSettings/Monocle.json\")\"\n" +
                "fi\n\n" +
                "case \"$PARENT_DIR\" in\n" +
                "  /*) RESOLVED_PARENT=\"$PARENT_DIR\" ;;\n" +
                "  *) RESOLVED_PARENT=\"$(cd \"$REPO_ROOT\" && mkdir -p \"$PARENT_DIR\" && cd \"$PARENT_DIR\" && pwd -P)\" ;;\n" +
                "esac\n" +
                "TARGET_PATH=\"$RESOLVED_PARENT/${REPO_NAME}-${SAFE_SLUG}\"\n\n" +
                "UWT=\"\"\n" +
                "for candidate in \\\n" +
                "  \"$CONFIGURED_UWT\" \\\n" +
                "  \"$REPO_ROOT/$CONFIGURED_UWT\" \\\n" +
                "  \"$REPO_ROOT/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$REPO_ROOT/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$REPO_ROOT/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\"; do\n" +
                "  if [ -n \"$candidate\" ] && [ -f \"$candidate\" ]; then UWT=\"$candidate\"; break; fi\n" +
                "done\n" +
                "if [ -z \"$UWT\" ] && command -v uwt >/dev/null 2>&1; then\n" +
                "  UWT=\"$(command -v uwt)\"\n" +
                "fi\n\n" +
                "if [ -n \"$UWT\" ]; then\n" +
                "  (cd \"$REPO_ROOT\" && bash \"$UWT\" new \"$WT_NAME\" \"$TARGET_PATH\") >&2\n" +
                "else\n" +
                "  git -C \"$REPO_ROOT\" worktree add -b \"$WT_NAME\" \"$TARGET_PATH\" >&2 || git -C \"$REPO_ROOT\" worktree add \"$TARGET_PATH\" \"$WT_NAME\" >&2\n" +
                "fi\n\n" +
                "if [ -f \"$TARGET_PATH/Library/Monocle/mcp/monocle-mcp.js\" ] && command -v node >/dev/null 2>&1; then\n" +
                "  node \"$TARGET_PATH/Library/Monocle/mcp/monocle-mcp.js\" --worktree-init \"$TARGET_PATH\" >&2 || {\n" +
                "    rc=$?\n" +
                "    if [ \"$rc\" -ne 2 ]; then exit \"$rc\"; fi\n" +
                "  }\n" +
                "fi\n\n" +
                "printf '%s\\n' \"$TARGET_PATH\"\n";
        }

        internal static List<string> SyncWorktreeAgentHooks(
            string projectRoot,
            MonocleWorkspaceSync.WorktreesConfig wtConfig)
        {
            var wiredFiles = new List<string>();
            if (string.IsNullOrWhiteSpace(projectRoot) || wtConfig == null || !wtConfig.enabled || !wtConfig.autoConfigureAgentHooks)
            {
                return wiredFiles;
            }

            string uwtPath = DiscoverUwtScriptPath(projectRoot, wtConfig.uwtScriptPath);
            if (string.IsNullOrEmpty(uwtPath))
            {
                return wiredFiles;
            }

            // 1. Write LF-enforced .monocle/hooks/worktree-setup.sh & claude-worktree-create.sh
            string setupHookFull = Path.Combine(projectRoot, ".monocle", "hooks", "worktree-setup.sh");
            WriteLfScriptIfChanged(setupHookFull, BuildWorktreeSetupHookScript());
            wiredFiles.Add(WorktreeSetupHookRelPath);

            string claudeHookFull = Path.Combine(projectRoot, ".monocle", "hooks", "claude-worktree-create.sh");
            WriteLfScriptIfChanged(claudeHookFull, BuildClaudeWorktreeCreateHookScript());
            wiredFiles.Add(ClaudeWorktreeCreateHookRelPath);

            // 2. Non-destructively merge into Cursor .cursor/worktrees.json (when .cursor/ exists or Cursor is active)
            string configuredEditor = MonocleIdeRouter.CurrentTarget.RawInstallationPath ?? string.Empty;
            string cursorDir = Path.Combine(projectRoot, ".cursor");
            if (Directory.Exists(cursorDir) ||
                configuredEditor.IndexOf("cursor", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                Directory.CreateDirectory(cursorDir);
                string cursorWtPath = Path.Combine(cursorDir, "worktrees.json");
                Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(cursorWtPath);
                if (!root.TryGetValue("setup-worktree", out object swObj) || swObj is not List<object> setupCmds)
                {
                    setupCmds = new List<object>();
                    root["setup-worktree"] = setupCmds;
                }

                const string cursorHookCmd = "bash .monocle/hooks/worktree-setup.sh \"$PWD\"";
                bool alreadyPresent = setupCmds.OfType<string>().Any(c =>
                    c.IndexOf(".monocle/hooks/worktree-setup.sh", StringComparison.Ordinal) >= 0);
                if (!alreadyPresent)
                {
                    setupCmds.Add(cursorHookCmd);
                }

                MonocleWorkspaceSync.WriteTextIfChanged(
                    cursorWtPath,
                    MonocleWorkspaceSync.MiniJson.Serialize(root, pretty: true) + "\n");
                wiredFiles.Add(".cursor/worktrees.json");
            }

            // 3. Non-destructively merge into Claude Code .claude/settings.json
            string claudeDir = Path.Combine(projectRoot, ".claude");
            if (Directory.Exists(claudeDir) || File.Exists(Path.Combine(projectRoot, "CLAUDE.md")) || File.Exists(Path.Combine(projectRoot, ".mcp.json")))
            {
                Directory.CreateDirectory(claudeDir);
                string claudeSettingsPath = Path.Combine(claudeDir, "settings.json");
                Dictionary<string, object> claudeRoot = MonocleWorkspaceSync.LoadExistingJsonObject(claudeSettingsPath);
                if (!claudeRoot.TryGetValue("hooks", out object hooksObj) || hooksObj is not Dictionary<string, object> hooks)
                {
                    hooks = new Dictionary<string, object>();
                    claudeRoot["hooks"] = hooks;
                }

                const string claudeCmd = "bash \"${CLAUDE_PROJECT_DIR:-.}/.monocle/hooks/claude-worktree-create.sh\"";
                bool canManage = !hooks.TryGetValue("WorktreeCreate", out object wcObj) ||
                                 wcObj is not List<object> existingWc ||
                                 existingWc.Count == 0 ||
                                 IsMonocleManagedClaudeWorktreeHook(existingWc);

                if (canManage)
                {
                    hooks["WorktreeCreate"] = new List<object>
                    {
                        new Dictionary<string, object>
                        {
                            ["hooks"] = new List<object>
                            {
                                new Dictionary<string, object>
                                {
                                    ["type"] = "command",
                                    ["command"] = claudeCmd
                                }
                            }
                        }
                    };
                    MonocleWorkspaceSync.WriteTextIfChanged(
                        claudeSettingsPath,
                        MonocleWorkspaceSync.MiniJson.Serialize(claudeRoot, pretty: true) + "\n");
                    wiredFiles.Add(".claude/settings.json");
                }
            }

            // 4. Ensure .monocle/ is ignored in .gitignore under # BEGIN MONOCLE:STYLE-ADAPTERS
            EnsureDotMonocleGitIgnored(projectRoot);

            return wiredFiles;
        }

        private static bool IsMonocleManagedClaudeWorktreeHook(List<object> worktreeCreateEntries)
        {
            foreach (object item in worktreeCreateEntries)
            {
                if (item is not Dictionary<string, object> outer) continue;
                if (outer.TryGetValue("command", out object directCmd) &&
                    directCmd is string ds &&
                    ds.IndexOf(".monocle/hooks/claude-worktree-create.sh", StringComparison.Ordinal) >= 0)
                {
                    return true;
                }
                if (outer.TryGetValue("hooks", out object innerObj) && innerObj is List<object> innerList)
                {
                    foreach (object sub in innerList)
                    {
                        if (sub is Dictionary<string, object> subDict &&
                            subDict.TryGetValue("command", out object cObj) &&
                            cObj is string cs &&
                            cs.IndexOf(".monocle/hooks/claude-worktree-create.sh", StringComparison.Ordinal) >= 0)
                        {
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        private static void EnsureDotMonocleGitIgnored(string projectRoot)
        {
            const string beginPrefix = "# BEGIN MONOCLE:STYLE-ADAPTERS";
            const string beginLine = "# BEGIN MONOCLE:STYLE-ADAPTERS (Auto-generated by Monocle)";
            const string endLine = "# END MONOCLE:STYLE-ADAPTERS";

            string giPath = Path.Combine(projectRoot, ".gitignore");
            string existing = File.Exists(giPath)
                ? File.ReadAllText(giPath, Encoding.UTF8).Replace("\r\n", "\n")
                : string.Empty;

            // If user already ignores .monocle/ outside our block, do nothing
            foreach (string rawLine in existing.Split('\n'))
            {
                string t = rawLine.Trim();
                if (t is ".monocle/" or "/.monocle/" or ".monocle")
                {
                    return;
                }
            }

            int bIdx = existing.IndexOf(beginPrefix, StringComparison.Ordinal);
            int eIdx = bIdx >= 0 ? existing.IndexOf(endLine, bIdx, StringComparison.Ordinal) : -1;

            if (bIdx >= 0 && eIdx > bIdx)
            {
                int bodyStart = existing.IndexOf('\n', bIdx);
                if (bodyStart > 0 && bodyStart < eIdx)
                {
                    string body = existing.Substring(bodyStart + 1, eIdx - (bodyStart + 1)).TrimEnd();
                    string updatedBody = string.IsNullOrEmpty(body) ? ".monocle/" : body + "\n.monocle/";
                    string next = existing.Substring(0, bodyStart + 1) + updatedBody + "\n" + existing.Substring(eIdx);
                    MonocleWorkspaceSync.WriteTextIfChanged(giPath, next);
                    return;
                }
            }

            string block = $"{beginLine}\n.monocle/\n{endLine}\n";
            string appended = string.IsNullOrWhiteSpace(existing)
                ? block
                : existing.TrimEnd() + "\n\n" + block;
            MonocleWorkspaceSync.WriteTextIfChanged(giPath, appended);
        }

        private static void WriteLfScriptIfChanged(string fullPath, string content)
        {
            string lfContent = (content ?? string.Empty).Replace("\r\n", "\n");
            if (MonocleWorkspaceSync.WriteTextIfChanged(fullPath, lfContent) && !MonocleWorkspaceSync.IsWindows)
            {
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = "/bin/chmod",
                        Arguments = $"+x \"{fullPath}\"",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    using Process proc = Process.Start(psi);
                    proc?.WaitForExit(2000);
                }
                catch
                {
                    // Best-effort executable bit
                }
            }
        }
    }
}
