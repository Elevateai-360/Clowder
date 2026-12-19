import Foundation
import ClowderComputerCore

func usage() -> Never {
    FileHandle.standardError.write(Data("usage: clowder-computer serve <clowder-pid>|watch <clowder-pid> raw|poll|--version\n".utf8))
    exit(2)
}

let args = CommandLine.arguments
guard args.count >= 2 else { usage() }

switch args[1] {
case "serve":
    guard args.count >= 3, let pid = Int32(args[2]) else { usage() }
    runServe(clowderPid: pid)
case "watch":
    guard args.count >= 4, let pid = Int32(args[2]), args[3] == "raw" || args[3] == "poll" else { usage() }
    runWatch(clowderPid: pid, wantRaw: args[3] == "raw")
case "--version":
    print(helperProtocolVersion)
    exit(0)
default:
    usage()
}
