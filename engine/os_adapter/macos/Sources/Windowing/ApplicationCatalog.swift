// Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.

import Foundation

/// Reads bundle metadata only. No launch, accessibility inspection, or persistent cache.
enum ApplicationCatalog {
    struct Running {
        let id: String
        let url: URL?
        let identifier: String?
        let name: String?
        let regularUI: Bool?

        init(id: String, url: URL?, identifier: String?, name: String?, regularUI: Bool? = nil) {
            self.id = id
            self.url = url
            self.identifier = identifier
            self.name = name
            self.regularUI = regularUI
        }
    }

    struct Entry {
        let id: String
        let displayName: String
        let isRunning: Bool
        let path: String?
        let identifier: String?
        let aliases: [String]

        /// `userLocalized` is the installed bundle's name in the user's language,
        /// already resolved by the caller. Running entries take their display
        /// name from the system's localized process name and pass none.
        init(
            id: String, displayName: String, isRunning: Bool, path: String? = nil, identifier: String? = nil,
            userLocalized: String? = nil
        ) {
            self.id = id
            self.displayName = displayName
            self.isRunning = isRunning
            self.path = path
            self.identifier = identifier
            // Keep the localized display name, but retain the bundle's other
            // declared names for selection. A name is not process identity.
            var names = [String]()
            if let path {
                let url = URL(fileURLWithPath: path)
                if url.pathExtension.lowercased() == "app", let bundle = Bundle(url: url) {
                    names = ApplicationCatalog.names(bundle, userLocalized: userLocalized)
                } else if url.pathExtension.lowercased() == "app" {
                    names = [url.deletingPathExtension().lastPathComponent]
                }
            }
            var seen: Set<String> = [displayName]
            aliases = names.filter { seen.insert($0).inserted }
        }

        var json: [String: Any] { ["id": id, "displayName": displayName, "isRunning": isRunning] }
        var nativeJSON: [String: Any] {
            var value = json.merging(["path": path as Any? ?? NSNull(), "identifier": identifier as Any? ?? NSNull()]) {
                _, new in new
            }
            if !aliases.isEmpty { value["aliases"] = aliases }
            return value
        }
    }

    /// Bundle's own Info lookups for another application follow this process's
    /// localization, and the driver bundle is English-only. Resolve the name
    /// the user sees from the application's own InfoPlist strings, in the first
    /// of the user's best-matching languages that declares one: a combined
    /// .loctable or a per-language .strings file. Nil when none does.
    static func userLocalizedName(_ bundle: Bundle, preferences: [String] = Locale.preferredLanguages) -> String? {
        func table(_ path: String?) -> [String: Any]? {
            path.flatMap { NSDictionary(contentsOfFile: $0) as? [String: Any] }
        }
        let combined = table(bundle.path(forResource: "InfoPlist", ofType: "loctable"))
        for language in Bundle.preferredLocalizations(from: bundle.localizations, forPreferences: preferences) {
            let own = table(bundle.path(
                forResource: "InfoPlist", ofType: "strings", inDirectory: nil, forLocalization: language))
            let shared = combined?[language] as? [String: Any]
            for key in ["CFBundleDisplayName", "CFBundleName"] {
                if let name = nonempty(shared?[key] as? String, own?[key] as? String) { return name }
            }
        }
        return nil
    }

    private static func nonempty(_ values: String?...) -> String? {
        values.compactMap { $0 }.first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    /// Every declared name of an application bundle, the user's language first.
    static func names(_ bundle: Bundle, preferences: [String] = Locale.preferredLanguages) -> [String] {
        names(bundle, userLocalized: userLocalizedName(bundle, preferences: preferences))
    }

    static func names(_ bundle: Bundle, userLocalized: String?) -> [String] {
        var names = [userLocalized]
        for key in ["CFBundleDisplayName", "CFBundleName"] {
            names.append(bundle.object(forInfoDictionaryKey: key) as? String)
            names.append(bundle.infoDictionary?[key] as? String)
        }
        names.append(bundle.bundleURL.deletingPathExtension().lastPathComponent)
        var seen = Set<String>()
        return names.compactMap { $0 }.filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && seen.insert($0).inserted
        }
    }

    private struct Candidate {
        let url: URL
        let identifier: String?
        let name: String
        let userLocalized: String?
        let regularUI: Bool?
    }

    /// A bundle's declared activation policy is useful before launch. Malformed
    /// or incomplete declarations remain unknown instead of excluding the app.
    private static func declaredRegularUI(_ bundle: Bundle?) -> Bool? {
        guard let bundle else { return nil }
        func flag(_ name: String) -> Bool? {
            guard let value = bundle.object(forInfoDictionaryKey: name) else { return false }
            if let number = value as? NSNumber {
                if number.doubleValue == 0 { return false }
                if number.doubleValue == 1 { return true }
            }
            if let text = value as? String {
                switch text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
                case "true", "yes", "1": return true
                case "false", "no", "0": return false
                default: break
                }
            }
            return nil
        }
        let agent = flag("LSUIElement"), background = flag("LSBackgroundOnly")
        if agent == true || background == true { return false }
        guard agent == false, background == false,
            bundle.object(forInfoDictionaryKey: "CFBundlePackageType") as? String == "APPL"
        else { return nil }
        return true
    }

    /// Finder-hidden application entry points (including symlinks) remain
    /// launchable. Skip private dot paths and hidden non-application containers,
    /// rather than FileManager's blanket skipsHiddenFiles filter.
    static func installedURLs(roots: [URL], continuing: () -> Bool = { true }) -> [URL] {
        var result = Set<URL>()
        for root in roots {
            guard continuing() else { break }
            guard
                let iterator = FileManager.default.enumerator(
                    at: root,
                    includingPropertiesForKeys: [.isHiddenKey, .isDirectoryKey, .isSymbolicLinkKey, .isPackageKey],
                    options: [.skipsPackageDescendants])
            else { continue }
            for case let url as URL in iterator {
                guard continuing() else { break }
                let attributes = try? url.resourceValues(forKeys: [
                    .isHiddenKey, .isDirectoryKey, .isSymbolicLinkKey, .isPackageKey
                ])
                if url.lastPathComponent.hasPrefix(".") {
                    if attributes?.isDirectory == true, attributes?.isSymbolicLink != true,
                        attributes?.isPackage != true
                    {
                        iterator.skipDescendants()
                    }
                    continue
                }
                if url.pathExtension.lowercased() == "app" {
                    let canonical = url.standardizedFileURL.resolvingSymlinksInPath()
                    if canonical.pathExtension.lowercased() == "app", Bundle(url: canonical)?.executableURL != nil {
                        result.insert(url.standardizedFileURL)
                    }
                } else if attributes?.isHidden == true, attributes?.isDirectory == true,
                    attributes?.isSymbolicLink != true, attributes?.isPackage != true
                {
                    iterator.skipDescendants()
                }
            }
        }
        return result.sorted { $0.path < $1.path }
    }

    static func list(
        roots: [URL], running: [Running], path: URL? = nil, continuing: () -> Bool = { true },
        preferences: [String] = Locale.preferredLanguages
    ) -> [Entry] {
        let exact = path?.standardizedFileURL.resolvingSymlinksInPath()
        let running = running.filter { app in
            guard let exact else { return true }
            return app.url?.standardizedFileURL.resolvingSymlinksInPath().path == exact.path
        }
        var candidates = [String: Candidate]()
        func add(_ url: URL) {
            let canonical = url.standardizedFileURL.resolvingSymlinksInPath()
            guard canonical.pathExtension.lowercased() == "app" else { return }
            let bundle = Bundle(url: canonical)
            guard bundle?.executableURL != nil, candidates[canonical.path] == nil else { return }
            let identifier = nonempty(bundle?.bundleIdentifier)
            let userLocalized = bundle.flatMap { userLocalizedName($0, preferences: preferences) }
            let name = nonempty(
                userLocalized,
                bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String,
                bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String,
                canonical.deletingPathExtension().lastPathComponent)!
            candidates[canonical.path] = Candidate(
                url: canonical, identifier: identifier, name: name, userLocalized: userLocalized,
                regularUI: declaredRegularUI(bundle))
        }
        // Explicit paths may lie outside the standard enumeration roots.
        for url in exact.map({ [$0] }) ?? installedURLs(roots: roots, continuing: continuing) {
            guard continuing() else { break }
            add(url)
        }
        // Deduplicate observations of one native lifetime, not installations.
        // NSWorkspace supplies application instances, not arbitrary helper PIDs.
        var activeByID = [String: Running]()
        for app in running { if activeByID[app.id] == nil { activeByID[app.id] = app } }
        let activePaths = Set(running.compactMap { $0.url?.standardizedFileURL.resolvingSymlinksInPath().path })
        // Include active bundles outside search roots when assessing duplicate IDs.
        var pathsByIdentifier = [String: Set<String>]()
        for app in candidates.values {
            if let id = app.identifier { pathsByIdentifier[id, default: []].insert(app.url.path) }
        }
        for app in running {
            if let id = app.identifier, let path = app.url?.standardizedFileURL.resolvingSymlinksInPath().path {
                pathsByIdentifier[id, default: []].insert(path)
            }
        }
        let installed = candidates.values.filter { !activePaths.contains($0.url.path) }.map { app in
            // Duplicate bundle IDs must remain selectable without ambiguous resolution.
            let id = app.identifier.flatMap { pathsByIdentifier[$0]?.count == 1 ? $0 : nil } ?? app.url.path
            return (
                entry: Entry(
                    id: id, displayName: app.name, isRunning: false, path: app.url.path, identifier: app.identifier,
                    userLocalized: app.userLocalized),
                regularUI: app.regularUI == true
            )
        }
        let active = activeByID.values.map { app in
            let bundle = app.url.flatMap { Bundle(url: $0) }
            let name = nonempty(
                app.name, bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String,
                bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String,
                app.url?.deletingPathExtension().lastPathComponent, app.identifier, "Unnamed application")!
            return (
                entry: Entry(
                    id: app.id, displayName: name, isRunning: true,
                    path: app.url?.standardizedFileURL.resolvingSymlinksInPath().path, identifier: app.identifier),
                regularUI: app.regularUI == true
            )
        }
        return (installed + active).sorted {
            if $0.entry.isRunning != $1.entry.isRunning { return $0.entry.isRunning }
            if $0.regularUI != $1.regularUI { return $0.regularUI }
            let order = $0.entry.displayName.localizedStandardCompare($1.entry.displayName)
            return order == .orderedSame ? $0.entry.id < $1.entry.id : order == .orderedAscending
        }.map { $0.entry }
    }
}
