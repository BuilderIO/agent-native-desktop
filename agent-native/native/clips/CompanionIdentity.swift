import AppKit
import Foundation
import Security

func result(_ value:[String:Any]) {
    guard let data=try? JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]) else {exit(1)}
    FileHandle.standardOutput.write(data);FileHandle.standardOutput.write(Data([10]))
}
func unavailable()->Never {result(["status":"unavailable"]);exit(0)}
func team(_ code:SecCode)->String? {
    var staticCode:SecStaticCode?
    guard SecCodeCopyStaticCode(code,SecCSFlags(),&staticCode)==errSecSuccess,let staticCode else{return nil}
    var info:CFDictionary?
    guard SecCodeCopySigningInformation(staticCode,SecCSFlags(rawValue:kSecCSSigningInformation),&info)==errSecSuccess,
          let dictionary=info as? [String:Any] else{return nil}
    return dictionary[kSecCodeInfoTeamIdentifier as String] as? String
}
var own:SecCode?
guard SecCodeCopySelf(SecCSFlags(),&own)==errSecSuccess,let own,let ownTeam=team(own),
      ownTeam.range(of:"^[A-Z0-9]{10}$",options:.regularExpression) != nil else {unavailable()}
let args=CommandLine.arguments
if args.count==2 && args[1]=="locate" {
    guard let bundle=NSWorkspace.shared.urlForApplication(toOpen:URL(string:"clips://open")!),
          let info=NSDictionary(contentsOf:bundle.appendingPathComponent("Contents/Info.plist")) as? [String:Any],
          (info["AgentNativeReturnProtocol"] as? Int)==1,
          let identifier=info["CFBundleIdentifier"] as? String,
          let executable=info["CFBundleExecutable"] as? String,
          identifier.range(of:"^[A-Za-z0-9.-]+$",options:.regularExpression) != nil,
          identifier=="com.clips.tray",!executable.contains("/"),!executable.isEmpty else {unavailable()}
    var code:SecStaticCode?
    guard SecStaticCodeCreateWithPath(bundle as CFURL,SecCSFlags(),&code)==errSecSuccess,let code else{unavailable()}
    var requirement:SecRequirement?
    let text="anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(ownTeam)\""
    guard SecRequirementCreateWithString(text as CFString,SecCSFlags(),&requirement)==errSecSuccess,
          SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate),requirement)==errSecSuccess else{unavailable()}
    result(["status":"ok","bundleId":identifier,"bundlePath":bundle.path,"executable":bundle.appendingPathComponent("Contents/MacOS").appendingPathComponent(executable).path])
} else if args.count==5 && args[1]=="verify",let pid=Int32(args[2]),pid>1 {
    let identifier=args[3],path=args[4]
    guard identifier=="com.clips.tray" else{unavailable()}
    var code:SecCode?
    guard SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,SecCSFlags(),&code)==errSecSuccess,let code else{unavailable()}
    var requirement:SecRequirement?
    let text="anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(ownTeam)\""
    guard SecRequirementCreateWithString(text as CFString,SecCSFlags(),&requirement)==errSecSuccess,
          SecCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate),requirement)==errSecSuccess else{unavailable()}
    var staticCode:SecStaticCode?
    guard SecCodeCopyStaticCode(code,SecCSFlags(),&staticCode)==errSecSuccess,let staticCode else{unavailable()}
    var codePath:CFURL?
    guard SecCodeCopyPath(staticCode,SecCSFlags(),&codePath)==errSecSuccess,let codePath else{unavailable()}
    let actual=(codePath as URL).resolvingSymlinksInPath().standardizedFileURL.path
    let expected=URL(fileURLWithPath:path).resolvingSymlinksInPath().standardizedFileURL.path
    guard actual==expected || actual.hasPrefix(expected+"/Contents/MacOS/") else{unavailable()}
    result(["status":"ok"])
} else {unavailable()}
