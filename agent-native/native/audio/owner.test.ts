import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import { AudioInputOwner } from "./owner.ts";

NodeTest.test(
  "malformed helper replies reject the outstanding operation and do not become a successful empty status",
  async () => {
    const failures: string[] = [];
    const owner = new AudioInputOwner({
      executable: "/fixture",
      spawn(_file, _args, options) {
        return NodeChildProcess.spawn(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import {createInterface} from 'node:readline'; createInterface({input:process.stdin}).on('line',line=>{const {id}=JSON.parse(line);console.log(JSON.stringify({id,ok:true,value:{enabled:true}}));});`,
          ],
          options,
        );
      },
      onState() {
        throw new Error("Invalid state must not be published");
      },
      onError(error) {
        failures.push(error.message);
      },
    });
    try {
      await NodeAssert.rejects(owner.request("status"), /Invalid native audio status/);
      NodeAssert.match(failures[0] ?? "", /Invalid native audio status/);
      await NodeAssert.rejects(owner.request("status"), /Invalid native audio status|exited/);
    } finally {
      await owner.close();
    }
  },
);
NodeTest.test("a missing bundled helper is an explicit failure and can be closed", async () => {
  const owner = new AudioInputOwner({
    executable: "/does-not-exist/agent-native-audio-helper",
    onState() {},
    onError() {},
  });
  try {
    await NodeAssert.rejects(owner.request("status"), /ENOENT/);
  } finally {
    await owner.close();
  }
});
