import { assert, expect } from "chai";
import { EventEmitter } from "events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir, userInfo } from "os";
import { join } from "path";
import * as sinon from "sinon";
import { AuthenticationType, Client, ClientChannel, ConnectConfig } from "ssh2";
import { StubbedInstance, stubInterface } from "ts-sinon";

import {
  SSHSession,
  createSession,
  getSession,
} from "../../../src/connection/ssh";
import { AutoExecType } from "../../../src/components/profile";
import { AuthHandler } from "../../../src/connection/ssh/auth";
import { clearFoundSasPaths } from "../../../src/connection/ssh/findSas";
import { assertThrowsAsync } from "../../utils";

/** Bytes from text (as UTF-8) and single byte values, in order. */
const bytes = (...parts: (string | number)[]): Buffer =>
  Buffer.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...Buffer.from(part)] : [part],
    ),
  );

/**
 * What SAS writes for the system variables code; setup finishes when it
 * arrives.
 */
const systemVarsOutput = (encoding = "utf-8") =>
  Buffer.from(`WORKDIR/tmp/work WORKDIREND\nSASENC ${encoding} SASENCEND\n`);

describe("ssh connection", () => {
  const seconds = 1000;
  let sandbox: sinon.SinonSandbox;
  let session: SSHSession;
  let streamOnStub;

  beforeEach(() => {
    sandbox = sinon.createSandbox({
      useFakeTimers: { shouldClearNativeTimers: true },
    });
    sandbox.clock;

    const config = {
      host: "host",
      username: "username",
      port: 22,
      saspath: "/path/to/sas_u8",
      persistent: false,
      sasOptions: [],
      agentSocket: "/agent/socket",
    };

    session = new SSHSession(config);
    session.onExecutionLogFn = () => {
      return;
    };
  });

  afterEach(() => {
    sandbox.restore();
    sandbox.clock.restore();
  });

  describe("setup", () => {
    it("calls connect with correct params", async () => {
      const config = {
        host: "host",
        username: "username",
        port: 22,
        saspath: "/path/to/sas_u8",
        persistent: false,
        sasOptions: [],
      };

      sandbox.stub(Client.prototype, "connect").callsFake(function () {
        this.emit("ready");
        return undefined;
      });

      const writeStub = sandbox.stub();
      sandbox.stub(Client.prototype, "shell").callsArgWithAsync(0, null, {
        on: (streamOnStub = sandbox.stub()),
        write: writeStub,
      });

      sandbox.stub(Client.prototype, "end");

      const sshStreamCloseStub = sandbox.stub();
      streamOnStub.withArgs("close").callsArgWithAsync(1).returns({
        close: sshStreamCloseStub,
      });

      session = new SSHSession(config);

      streamOnStub.callsFake((event, callback) => {
        if (event === "data") {
          //simulate a question mark to resolve the promise
          callback("?");
          callback(systemVarsOutput());
        }
      });

      await session.setup();

      // SAS starts with the pty echo off and unwrapped log lines.
      const launch = writeStub.args
        .map((args) => String(args[0]))
        .find((chunk) => chunk.includes("/path/to/sas_u8"));
      expect(launch?.startsWith("stty -echo; ")).to.be.true;
      expect(launch).to.include("/path/to/sas_u8 -nodms");
      expect(launch).to.include("-linesize max");
    });

    describe("without saspath and port", () => {
      // Answers the command that looks for SAS on the server.
      const stubExec = (stdout: string, code: number) => {
        const channel = Object.assign(new EventEmitter(), {
          stderr: new EventEmitter(),
        });
        // Answer once the reader listens (the sandbox fakes the timers).
        channel.on("newListener", (event: string) => {
          if (event === "close") {
            void Promise.resolve().then(() => {
              channel.emit("data", Buffer.from(stdout));
              channel.emit("close", code);
            });
          }
        });
        return sandbox
          .stub(Client.prototype, "exec")
          .callsArgWith(1, undefined, channel);
      };

      beforeEach(() => clearFoundSasPaths());
      afterEach(() => clearFoundSasPaths());

      it("connects on port 22 as the local user and starts the SAS it finds", async () => {
        const connectStub = sandbox
          .stub(Client.prototype, "connect")
          .callsFake(function () {
            this.emit("ready");
            return undefined;
          });
        const execStub = stubExec("Welcome!\n/opt/sas/found/sas\n", 0);
        const writeStub = sandbox.stub();
        const onStub = sandbox.stub().callsFake((event, callback) => {
          if (event === "data") {
            callback("?");
            callback(systemVarsOutput());
          }
        });
        sandbox.stub(Client.prototype, "shell").callsArgWithAsync(0, null, {
          on: onStub,
          write: writeStub,
        });

        session = new SSHSession({
          host: "host",
          persistent: false,
          sasOptions: [],
        });
        await session.setup();

        expect(connectStub.firstCall.args[0]).to.include({
          port: 22,
          username: userInfo().username,
        });
        expect(String(execStub.firstCall.args[0])).to.include("command -v sas");
        const launch = writeStub.args
          .map((args) => String(args[0]))
          .find((chunk) => chunk.startsWith("stty -echo; "));
        expect(launch).to.include("/opt/sas/found/sas -nodms");
        expect(session.foundSasPath()).to.equal("/opt/sas/found/sas");
      });

      it("fails setup when SAS isn't on the server", async () => {
        sandbox.stub(Client.prototype, "connect").callsFake(function () {
          this.emit("ready");
          return undefined;
        });
        stubExec("", 1);
        const shellStub = sandbox.stub(Client.prototype, "shell");
        sandbox.stub(Client.prototype, "end");

        session = new SSHSession({
          host: "host",
          username: "username",
          persistent: false,
          sasOptions: [],
        });
        await assertThrowsAsync(async () => {
          await session.setup();
        }, "SAS was not found on host.");
        expect(shellStub.called).to.be.false;
      });
    });

    it("rejects on connection error", async () => {
      const config = {
        host: "host",
        username: "username",
        port: 22,
        saspath: "/path/to/sas_u8",
        persistent: false,
        sasOptions: [],
        agentSocket: "/agent/socket",
      };

      sandbox.stub(Client.prototype, "connect").callsFake(function () {
        this.emit("error", new Error("SSH Connection Failed"));
        return undefined;
      });

      session = new SSHSession(config);
      await assertThrowsAsync(async () => {
        await session.setup();
      }, "SSH Connection Failed");
    });

    it("rejects on shell error", async () => {
      const config = {
        host: "host",
        username: "username",
        port: 22,
        saspath: "/path/to/sas_u8",
        persistent: false,
        sasOptions: [],
        agentSocket: "/agent/socket",
      };

      sandbox.stub(Client.prototype, "connect").callsFake(function () {
        this.emit("ready");
        return undefined;
      });

      sandbox.stub(Client.prototype, "shell").callsFake((cb) => {
        cb(new Error("Shell Connection Failed"), null);
        return this;
      });

      session = new SSHSession(config);

      await assertThrowsAsync(async () => {
        await session.setup();
      }, "Shell Connection Failed");
    });
  });

  describe("signing in", () => {
    const config = {
      host: "host",
      username: "username",
      saspath: "/path/to/sas_u8",
      persistent: false,
    };
    let home: string;
    let saved: { home?: string; sock?: string };
    let notes: string[];

    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), "positron-sas-signin-"));
      mkdirSync(join(home, ".ssh"));
      saved = { home: process.env.HOME, sock: process.env.SSH_AUTH_SOCK };
      process.env.HOME = home;
      process.env.SSH_AUTH_SOCK = "";
      notes = [];
    });

    afterEach(() => {
      process.env.HOME = saved.home;
      if (saved.sock === undefined) {
        delete process.env.SSH_AUTH_SOCK;
      } else {
        process.env.SSH_AUTH_SOCK = saved.sock;
      }
      rmSync(home, { recursive: true, force: true });
    });

    /** The session's ssh2 auth handler, as one call per answer. */
    const signIn = (session: SSHSession) => {
      let connectConfig: ConnectConfig | undefined;
      sandbox.stub(Client.prototype, "connect").callsFake(function (cfg) {
        connectConfig = cfg;
        return this;
      });
      session.onExecutionLogFn = (lines) =>
        notes.push(...lines.map((l) => l.line));
      void session.setup().catch(() => undefined);
      const handler = connectConfig?.authHandler;
      if (typeof handler !== "function") {
        expect.fail("no auth handler");
      }
      return (authsLeft: AuthenticationType[] | null) =>
        new Promise((resolve) => {
          void handler(authsLeft, false, resolve);
        });
    };

    const stubAuth = (session: SSHSession) => {
      const handler: AuthHandler = Reflect.get(session, "_authHandler");
      sandbox.stub(handler, "privateKeyAuth").callsFake(async (path) => {
        if (path.endsWith("id_rsa")) {
          throw new Error("Unsupported key format");
        }
        return { type: "publickey", key: path, username: "username" };
      });
      return sandbox
        .stub(handler, "passwordAuth")
        .resolves({ type: "password", password: "pw", username: "username" });
    };

    it("tries the key again on a new connection, before the password", async () => {
      writeFileSync(join(home, ".ssh", "id_ecdsa"), "");
      const session = new SSHSession(config);
      const password = stubAuth(session);
      const ask = signIn(session);
      expect(await ask(null)).to.include({ type: "none" });
      expect(await ask(["publickey", "password"])).to.include({
        type: "publickey",
      });
      // The key was accepted. A reconnect starts over.
      expect(await ask(null)).to.include({ type: "none" });
      expect(await ask(["publickey", "password"])).to.include({
        type: "publickey",
      });
      expect(password.called).to.be.false;
    });

    it("says which keys it skipped and which the server turned down", async () => {
      writeFileSync(join(home, ".ssh", "id_ecdsa"), "");
      writeFileSync(join(home, ".ssh", "id_rsa"), "");
      const session = new SSHSession(config);
      stubAuth(session);
      const ask = signIn(session);
      await ask(null);
      expect(await ask(["publickey", "password"])).to.include({
        type: "publickey",
      });
      expect(await ask(["publickey", "password"])).to.equal(undefined);
      expect(await ask(["publickey", "password"])).to.include({
        type: "password",
      });
      expect(notes.join("\n")).to.contain(
        `host did not accept the key from ${join(home, ".ssh", "id_ecdsa")}.`,
      );
      expect(notes.join("\n")).to.contain(
        `Skipped the key file ${join(home, ".ssh", "id_rsa")}: Unsupported key format`,
      );
    });

    it("says when there is no key to try", async () => {
      const session = new SSHSession(config);
      stubAuth(session);
      const ask = signIn(session);
      await ask(null);
      expect(await ask(["publickey", "password"])).to.equal(undefined);
      expect(notes.join("\n")).to.contain("No SSH key to sign in with");
    });

    it("goes on when the SSH agent fails", async () => {
      const agentError = Object.assign(
        new Error("Failed to connect to agent"),
        {
          level: "agent",
        },
      );
      sandbox.stub(Client.prototype, "connect").callsFake(function () {
        this.emit("error", agentError);
        this.emit("ready");
        return this;
      });
      sandbox.stub(Client.prototype, "shell").callsArgWithAsync(0, null, {
        on: (streamOnStub = sandbox.stub()),
        write: sandbox.stub(),
      });
      streamOnStub.callsFake((event, callback) => {
        if (event === "data") {
          callback("?");
          callback(systemVarsOutput());
        }
      });
      const session = new SSHSession(config);
      session.onExecutionLogFn = (lines) =>
        notes.push(...lines.map((l) => l.line));
      await session.setup();
      expect(notes.join("\n")).to.contain(
        "Skipped the SSH agent: Failed to connect to agent",
      );
    });
  });

  describe("run", () => {
    let streamStub: StubbedInstance<ClientChannel>;
    let onDataListener;

    const config = {
      host: "host",
      username: "username",
      port: 22,
      saspath: "/path/to/sas_u8",
      persistent: false,
      sasOptions: [],
      agentSocket: "/agent/socket",
    };

    const session = new SSHSession(config);
    session.onExecutionLogFn = () => {
      return;
    };

    beforeEach(() => {
      streamStub = stubInterface<ClientChannel>();
      sandbox.stub(Client.prototype, "connect").callsFake(function () {
        this.emit("ready");
        return undefined;
      });

      sandbox.stub(Client.prototype, "shell").callsFake((callback) => {
        callback(null, streamStub);
        return this;
      });

      streamStub.on.callsFake((event, callback) => {
        if (event === "data") {
          onDataListener = callback;
          //need to pass a "?" to the callback to resolve the promise here
          onDataListener("?");
          onDataListener(systemVarsOutput());
          return this;
        }
      });
    });

    afterEach(() => {
      streamStub = undefined;
      onDataListener = undefined;
    });

    it("writes code input to stream", async () => {
      let onDataListener;
      streamStub.on.callsFake((event, callback) => {
        if (event === "data") {
          onDataListener = callback;
          //need to pass a "?" to the callback to resolve the promise here
          onDataListener("?");
          onDataListener(systemVarsOutput());
          return this;
        }
      });

      try {
        await session.setup();
      } catch (err) {
        const error: Error = err;
        assert.fail(error.message);
      }

      streamStub.write.callsFake((chunk, cb) => {
        if (chunk === "%put --vscode-sas-extension-submit-end--;\n") {
          if (cb) {
            cb(null);
          }

          if (onDataListener) {
            // send back end code to finish running
            onDataListener("--vscode-sas-extension-submit-end--\n");
          }
        }
        return true;
      });
      await session.run("test code").catch((err) => assert.fail(err));

      expect(streamStub.write.calledWith("test code\n")).to.be.true;
      expect(
        streamStub.write.calledWith(
          "%put --vscode-sas-extension-submit-end--;\n",
        ),
      ).to.be.true;
    });

    it("takes the ODS body file name from the code, not from an echo", async () => {
      let onDataListener;
      streamStub.on.callsFake((event, callback) => {
        if (event === "data") {
          onDataListener = callback;
          onDataListener("?");
          onDataListener(systemVarsOutput());
          return this;
        }
      });
      await session.setup();

      const commands: string[] = [];
      sandbox.stub(Client.prototype, "exec").callsFake((command, callback) => {
        commands.push(String(command));
        const emitter = new EventEmitter();
        const channel = stubInterface<ClientChannel>();
        channel.on.callsFake((event, listener) => {
          emitter.on(String(event), (...args: unknown[]) => listener(...args));
          return channel;
        });
        callback(null, channel);
        emitter.emit("data", Buffer.from('<div id="IDX1">result</div>'));
        emitter.emit("close", 0);
        return this;
      });
      // The log carries no body= line (no pty echo, OPTIONS NOSOURCE).
      streamStub.write.callsFake((chunk) => {
        if (chunk === "%put --vscode-sas-extension-submit-end--;\n") {
          onDataListener("--vscode-sas-extension-submit-end--\n");
        }
        return true;
      });

      const result = await session.run(
        'ods html5(id=vscode)\n  body="6f1e2d3c-4b5a-4987-a6b5-c4d3e2f1a0b9.htm";\nproc print data=sashelp.class; run;',
      );

      expect(commands[0]).to.match(
        /6f1e2d3c-4b5a-4987-a6b5-c4d3e2f1a0b9\.htm$/,
      );
      expect(result.html5).to.include("IDX1");
    });

    it("writes code and reads the log in a wlatin1 session's encoding", async () => {
      let onDataListener;
      streamStub.on.callsFake((event, callback) => {
        if (event === "data") {
          onDataListener = callback;
          onDataListener(Buffer.from("?"));
          onDataListener(systemVarsOutput("wlatin1"));
          return this;
        }
      });
      // A new session: the shared one is connected already, in UTF-8.
      const latinSession = new SSHSession(config);
      const executionLog: string[] = [];
      latinSession.onExecutionLogFn = (logs) =>
        executionLog.push(...logs.map((l) => l.line));
      await latinSession.setup();

      streamStub.write.callsFake((chunk) => {
        if (chunk === "%put --vscode-sas-extension-submit-end--;\n") {
          onDataListener(
            bytes(0xe4, "\n--vscode-sas-extension-submit-end--\n"),
          );
        }
        return true;
      });
      await latinSession.run("%put ä;");

      const code = streamStub.write
        .getCalls()
        .map((call) => call.args[0])
        .find((arg) => Buffer.isBuffer(arg));
      expect(Buffer.isBuffer(code)).to.be.true;
      expect([...code]).to.deep.equal([
        ...Buffer.from("%put "),
        0xe4,
        ...Buffer.from(";\n"),
      ]);
      expect(executionLog).to.include("ä");
    });

    it("runs long-running code to completion", async () => {
      let onDataListener;
      streamStub.on.callsFake((event, callback) => {
        if (event === "data") {
          onDataListener = callback;
          //need to pass a "?" to the callback to resolve the promise here
          onDataListener("?");
          onDataListener(systemVarsOutput());
          return this;
        }
      });

      try {
        await session.setup();
      } catch (err) {
        const error: Error = err;
        assert.fail(error.message);
      }

      streamStub.write.callsFake((chunk, cb) => {
        if (chunk === "%put --vscode-sas-extension-submit-end--;\n") {
          if (cb) {
            cb(null);
          }

          if (onDataListener) {
            //here we define long running as a value that exceeds the timeout values set in the provider
            sandbox.clock.tick(50 * seconds);
            // send back end code to finish running
            onDataListener("--vscode-sas-extension-submit-end--\n");
          }
        }
        return true;
      });
      await session.run("test code").catch((err) => assert.fail(err));
    });

    describe("autoExec", () => {
      const autoExec = [
        { type: AutoExecType.Line as const, line: "options pagesize=max;" },
        { type: AutoExecType.Line as const, line: "%let x = 1;" },
      ];
      let sasOutput: (data: string | Buffer) => void;

      beforeEach(() => {
        streamStub.on.callsFake((event, callback) => {
          if (event === "data") {
            sasOutput = (data) => callback(data);
            callback("?");
            callback(systemVarsOutput());
          }
          return streamStub;
        });
      });

      /** The marker SAS is asked to write after the autoExec lines. */
      const syncMarker = () => {
        const put = streamStub.write
          .getCalls()
          .map((call) => String(call.args[0]))
          .find((text) => text.startsWith("%put --positron-sas-attach-"));
        return put?.replace("%put ", "").replace(";\n", "");
      };

      it("runs the profile's autoExec lines once SAS has started, before code", async () => {
        const withAutoExec = new SSHSession({ ...config, autoExec });
        withAutoExec.onExecutionLogFn = () => {};
        await withAutoExec.setup();

        const written = streamStub.write.getCalls().map((c) => String(c.args[0]));
        const at = written.indexOf("options pagesize=max;\n%let x = 1;\n");
        expect(at).to.be.greaterThan(-1);
        // After the system variables code that ends setup.
        expect(written.findIndex((t) => t.includes("WORKDIR"))).to.be.lessThan(at);

        // Code waits for the lines to end.
        const run = withAutoExec.run("test code");
        await Promise.resolve();
        expect(streamStub.write.calledWith("test code\n")).to.be.false;

        // Their log isn't part of the run; the marker ends them.
        sasOutput("NOTE: autoexec log line\n");
        expect(streamStub.write.calledWith("test code\n")).to.be.false;
        sasOutput(`${syncMarker()}\n`);
        await Promise.resolve();
        await Promise.resolve();
        expect(streamStub.write.calledWith("test code\n")).to.be.true;
        sasOutput("--vscode-sas-extension-submit-end--\n");
        await run;
      });

      it("writes nothing extra for a profile without autoExec", async () => {
        await session.setup();
        expect(syncMarker()).to.equal(undefined);
      });

      it("doesn't run them again in a session attached to", async () => {
        const attached = new SSHSession({ ...config, autoExec, attachTo: "abc" });
        attached.onExecutionLogFn = () => {};
        // Setup of an attach goes through the persistent channel; finish it
        // directly, as when the server has no saved state for the session.
        Reflect.set(attached, "_stream", streamStub);
        Reflect.apply(Reflect.get(attached, "finishSetup"), attached, ["utf-8"]);
        const written = streamStub.write.getCalls().map((c) => String(c.args[0]));
        expect(written).to.not.include("options pagesize=max;\n%let x = 1;\n");
        expect(syncMarker()).to.equal(undefined);
      });
    });

    it("rejects a run when the connection closes, and runs after it", async () => {
      const dropped = new SSHSession(config);
      dropped.onExecutionLogFn = () => {};
      await dropped.setup(true);

      const runPromise = dropped.run("data _null_; run;");
      Reflect.get(dropped, "_conn").emit("close");

      await assertThrowsAsync(
        () => runPromise,
        "The connection to the SAS server closed",
      );
      await assertThrowsAsync(
        () => dropped.run("data _null_; run;"),
        "The connection to the SAS server closed",
      );
    });
  });

  describe("close", () => {
    let streamStub: StubbedInstance<ClientChannel>;
    let onDataListener;

    beforeEach(() => {
      streamStub = stubInterface<ClientChannel>();
      sandbox.stub(Client.prototype, "connect").callsFake(function () {
        this.emit("ready");
        return undefined;
      });

      sandbox.stub(Client.prototype, "shell").callsFake((callback) => {
        callback(null, streamStub);
        return this;
      });

      streamStub.on.callsFake((event, callback) => {
        if (event === "data") {
          onDataListener = callback;
          //need to pass a "?" to the callback to resolve the promise here
          onDataListener("?");
          onDataListener(systemVarsOutput());
          return this;
        }
      });
    });

    afterEach(() => {
      streamStub = undefined;
      onDataListener = undefined;
    });

    it("writes closing commands to ssh session", async () => {
      streamStub.write.callsFake((chunk, cb) => {
        if (chunk === "%put --vscode-sas-extension-submit-end--;\n") {
          if (cb) {
            cb(null);
          }

          if (onDataListener) {
            //need to pass a "?" to the callback to resolve the promise here
            onDataListener("?");
          }
        }
        return true;
      });

      try {
        await session.setup();
        await session.close();
      } catch (err) {
        assert.fail(err);
      }

      expect(streamStub.write.calledWith("endsas;\n")).to.be.true;
      expect(streamStub.close.calledOnce).to.be.true;
    });
  });

  describe("getSession", () => {
    let config;
    beforeEach(() => {
      process.env.SSH_AUTH_SOCK = "val";
      config = {
        host: "host",
        username: "username",
        saspath: "saspath",
        persistent: false,
        sasOptions: ["-nonews"],
        port: 22,
      };
    });

    afterEach(() => {
      delete process.env.SSH_AUTH_SOCK;
    });

    it("builds a well-formed ssh session instance", () => {
      const session = getSession(config);

      expect(session).to.not.equal(undefined);
    });

    it("createSession returns sessions separate from the shared one", async () => {
      const shared = getSession(config);
      const session1 = createSession(config);
      const session2 = createSession(config);

      expect(session1).to.not.equal(session2);
      expect(session1).to.not.equal(shared);

      // Closing a separate session must not reset the shared one.
      await session1.close();
      expect(getSession(config)).to.equal(shared);
    });
  });
});
