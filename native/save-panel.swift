// save-panel — show an NSSavePanel in its own process and print the chosen path.
//
// Usage: save-panel --name <file name> --dir <directory>
//   stdout: chosen POSIX path (exit 0)
//   exit 2: user cancelled
//   stderr: one debug line, then errors
//
// Built universal (arm64 + x86_64) with -target *-apple-macos14.0 so the same
// binary runs on macOS 14, 15, 26 and 27.

import AppKit
import Foundation
import UniformTypeIdentifiers

func emitError(_ message: String) {
    FileHandle.standardError.write(Data(("save-panel: " + message + "\n").utf8))
}

var arguments = CommandLine.arguments
var fileName = "未命名.flac"
var directory = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first?.path
    ?? (NSHomeDirectory() as NSString).appendingPathComponent("Downloads")

var index = 1
while index < arguments.count {
    let flag = arguments[index]
    if flag == "--name", index + 1 < arguments.count {
        fileName = arguments[index + 1]
        index += 2
    } else if flag == "--dir", index + 1 < arguments.count {
        directory = arguments[index + 1]
        index += 2
    } else {
        index += 1
    }
}

FileHandle.standardError.write(Data("debug: name=\(fileName) dir=\(directory)\n".utf8))

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let panel = NSSavePanel()
panel.title = "保存音乐"
panel.message = "选择保存位置"
panel.prompt = "保存"
panel.canCreateDirectories = true
// isExtensionHidden must be set BEFORE the name, otherwise AppKit hides the
// extension and "song.flac" shows up in the field as "song".
panel.isExtensionHidden = false
panel.nameFieldStringValue = fileName
if FileManager.default.fileExists(atPath: directory) {
    panel.directoryURL = URL(fileURLWithPath: directory)
}
let extensionName = (fileName as NSString).pathExtension
if !extensionName.isEmpty, let type = UTType(filenameExtension: extensionName) {
    panel.allowedContentTypes = [type]
}

// Never call app.activate(ignoringOtherApps:) here. This helper is a separate
// process: activating it hands it the front-most slot, the host app resigns
// active, and its NSPopover (a transient window) is dismissed automatically —
// from the user's point of view every page in the app vanishes the moment the
// save dialog opens. Instead the panel is made floating + key-only-if-needed,
// so it accepts typing and lives above the host without stealing focus.
panel.hidesOnDeactivate = false
panel.becomesKeyOnlyIfNeeded = true
panel.level = .floating
panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

panel.begin { response in
    if response == .OK, let url = panel.url {
        FileHandle.standardOutput.write(Data((url.path + "\n").utf8))
        exit(0)
    }
    exit(2)
}

panel.makeKeyAndOrderFront(nil)
app.run()
