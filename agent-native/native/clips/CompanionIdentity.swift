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
// Local builds use an integrity-sealed embedded child, never an arbitrary standalone ad-hoc app.
func staticLocal(_ url:URL,_ identifier:String)->Bool {
    var code:SecStaticCode?;var requirement:SecRequirement?;var info:CFDictionary?
    guard SecStaticCodeCreateWithPath(url as CFURL,SecCSFlags(),&code)==errSecSuccess,let code,
          SecRequirementCreateWithString("identifier \"\(identifier)\"" as CFString,SecCSFlags(),&requirement)==errSecSuccess,
          SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate),requirement)==errSecSuccess,
          SecCodeCopySigningInformation(code,SecCSFlags(rawValue:kSecCSSigningInformation),&info)==errSecSuccess,
          let dictionary=info as? [String:Any],let flags=dictionary[kSecCodeInfoFlags as String] as? NSNumber else{return false}
    return flags.uint32Value & 2 != 0
}
@_silgen_name("proc_pidpath")
func processExecutablePath(_ pid:Int32,_ buffer:UnsafeMutableRawPointer,_ size:UInt32)->Int32
func exactExecutable(_ pid:Int32,_ bundle:URL)->String? {
    guard let info=NSDictionary(contentsOf:bundle.appendingPathComponent("Contents/Info.plist")) as? [String:Any],
          let executable=info["CFBundleExecutable"] as? String,!executable.isEmpty,!executable.contains("/") else{return nil}
    let expected=bundle.appendingPathComponent("Contents/MacOS").appendingPathComponent(executable).resolvingSymlinksInPath().standardizedFileURL.path
    var bytes=[CChar](repeating:0,count:4096)
    let count=bytes.withUnsafeMutableBytes{processExecutablePath(pid,$0.baseAddress!,UInt32($0.count))}
    guard count>0 else{return nil}
    let actual=URL(fileURLWithPath:String(cString:bytes)).resolvingSymlinksInPath().standardizedFileURL.path
    return actual==expected ? expected : nil
}
func dynamicLocal(_ pid:Int32,_ identifier:String,_ bundle:URL)->Bool {
    var code:SecCode?;var staticCode:SecStaticCode?;var path:CFURL?;var requirement:SecRequirement?
    guard SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,SecCSFlags(),&code)==errSecSuccess,let code,
          SecRequirementCreateWithString("identifier \"\(identifier)\"" as CFString,SecCSFlags(),&requirement)==errSecSuccess,
          SecCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate),requirement)==errSecSuccess,
          SecCodeCopyStaticCode(code,SecCSFlags(),&staticCode)==errSecSuccess,let staticCode,
          SecCodeCopyPath(staticCode,SecCSFlags(),&path)==errSecSuccess,let path else{return false}
    let actual=(path as URL).resolvingSymlinksInPath().standardizedFileURL.path
    let expected=bundle.resolvingSymlinksInPath().standardizedFileURL.path
    guard let executable=exactExecutable(pid,bundle) else{return false}
    return actual==expected || actual==executable
}
func embeddedLocal()->(URL,String)? {
    let helper=URL(fileURLWithPath:CommandLine.arguments[0]).resolvingSymlinksInPath().standardizedFileURL
    let root=helper.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    guard helper.path==root.appendingPathComponent("Contents/Resources/native/agent-native-companion-identity").path,
          let host=NSDictionary(contentsOf:root.appendingPathComponent("Contents/Info.plist")) as? [String:Any],
          host["CFBundleIdentifier"] as? String=="com.agentnative.app",host["AgentNativeLocalCompanionProtocol"] as? Int==1,
          staticLocal(root,"com.agentnative.app"),dynamicLocal(getppid(),"com.agentnative.app",root) else{return nil}
    let child=root.appendingPathComponent("Contents/Resources/companion/Clips.app")
    guard let info=NSDictionary(contentsOf:child.appendingPathComponent("Contents/Info.plist")) as? [String:Any],
          info["AgentNativeReturnProtocol"] as? Int==1,info["CFBundleIdentifier"] as? String=="com.clips.tray",
          let executable=info["CFBundleExecutable"] as? String,!executable.isEmpty,!executable.contains("/"),
          staticLocal(child,"com.clips.tray") else{return nil}
    return(child,executable)
}
let args=CommandLine.arguments
if let (child,executable)=embeddedLocal() {
    if args.count==2 && args[1]=="locate" {
        result(["status":"ok","bundleId":"com.clips.tray","bundlePath":child.path,"executable":child.appendingPathComponent("Contents/MacOS").appendingPathComponent(executable).path,"mode":"embedded-local"])
    } else if args.count==5 && args[1]=="verify",let pid=Int32(args[2]),pid>1,args[3]=="com.clips.tray",
              URL(fileURLWithPath:args[4]).resolvingSymlinksInPath().standardizedFileURL.path==child.path,dynamicLocal(pid,"com.clips.tray",child) {
        result(["status":"ok"])
    } else {unavailable()}
    exit(0)
}
var own:SecCode?
guard SecCodeCopySelf(SecCSFlags(),&own)==errSecSuccess,let own,let ownTeam=team(own),
      ownTeam.range(of:"^[A-Z0-9]{10}$",options:.regularExpression) != nil else {unavailable()}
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
    guard let executable=exactExecutable(pid,URL(fileURLWithPath:path)),actual==expected || actual==executable else{unavailable()}
    result(["status":"ok"])
} else {unavailable()}
