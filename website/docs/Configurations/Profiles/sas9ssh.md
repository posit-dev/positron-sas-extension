---
sidebar_position: 4
---

# SAS 9.4 (remote - SSH) Connection Profile

A SAS 9.4 (remote - SSH) connection works with SAS servers on UNIX, Linux and Windows. For a server on Windows, see [SAS 9.4 on Windows](#sas-94-on-windows). On UNIX and Linux, the SSH connection method uses SSH to authenticate to a SAS server and runs SAS code using [Interactive Line Mode](https://go.documentation.sas.com/doc/en/pgmsascdc/9.4_3.5/hostunx/n16ui9f6dacn8pn1t0y2hgxgi7wa.htm). Several authentication methods are available to create a secure connection to the SAS 9.4 server.

:::note

You can use the console log to help debug connection issues. For more information, see [How do I debug connection failures?](../../faq.md#how-do-i-debug-connection-failures)

:::

## Profile Anatomy

A SAS 9.4 (remote – SSH) connection profile includes the following parameters:

`"connectionType": "ssh"`

| Name                 | Description                          | Additional Notes                                                              |
| -------------------- | ------------------------------------ | ----------------------------------------------------------------------------- |
| `host`               | SSH Server Host                      | Appears when hovering over the status bar.                                    |
| `username`           | SSH Server Username (optional)       | The username to establish the SSH connection to the server. The default is your user name on the machine where Positron runs, as with the `ssh` command. |
| `port`               | SSH Server Port (optional)           | The SSH port of the SSH server. The default is 22, so set it only for another port. |
| `saspath`            | Path to SAS Executable on the server (optional on UNIX and Linux) | A fully qualified path on the SSH server to a SAS executable file. Without it, the extension [finds SAS on the server](#finding-sas-on-the-server). |
| `privateKeyFilePath` | SSH Private Key File (optional)      | Must be a fully qualified path on the same machine that Positron is running on. Without it, the extension tries the keys in your SSH agent, then `~/.ssh/id_ed25519`, `~/.ssh/id_ecdsa` and `~/.ssh/id_rsa`, as the `ssh` command does. |
| `persistent`         | Keep SAS running on the server (optional) | UNIX and Linux servers. On by default; set `false` to end SAS with the connection. See [Keeping the SAS Session When the Connection Drops](#keeping-the-sas-session-when-the-connection-drops). |
| `persistentIdleTimeout` | Idle timeout in minutes (optional) | With `persistent`: minutes without a connected client after which the SAS session ends. The default is 120; 0 means never. |
| `autoExec`           | Code to run when SAS starts (optional)    | UNIX and Linux servers. See [SAS Autoexec Settings](./additional.md#sas-autoexec-settings). Not used for SAS on Windows.             |

The smallest profile for a UNIX or Linux server names only the host. It signs in as your user name on the machine where Positron runs (on Windows, without the domain), on port 22, and [finds SAS on the server](#finding-sas-on-the-server):

```json
"linux-sas": {
    "connectionType": "ssh",
    "host": "sas.example.com"
}
```

Add `username` if your account on the server has another name. To sign in, the profile tries the keys in your SSH agent, then the key files `ssh` uses by default (`~/.ssh/id_ed25519`, `~/.ssh/id_ecdsa`, `~/.ssh/id_rsa`), and then asks for your password. So a key you already use with `ssh` works without further settings; see [A Key Without a Passphrase](#a-key-without-a-passphrase) to set one up. For a key file with another name, set `privateKeyFilePath`: then the extension uses only that key.

The extension opens a shell on the server, turns off the terminal echo with `stty -echo`, and starts SAS with `-nodms -noterminal -nosyntaxcheck -linesize max`, followed by the `sasOptions` of the profile. With `-linesize max`, SAS doesn't wrap log lines, so the Positron console can hide the code the extension adds around each submission. A `-linesize` in `sasOptions` comes later and takes precedence.

## Finding SAS on the Server

Without `saspath`, the extension looks for SAS on a UNIX or Linux server when the session starts, in the same places the automatic `local` profile looks on this machine (see [SAS 9.4 (local - stdio)](./sas9stdio.md)), and uses the first that is an executable file:

1. `/opt/sas/viya/home/SASFoundation/sas` (SAS Analytics Pro)
2. `/opt/sas/viya/home/SASFoundation/bin/sas_u8`
3. In `/opt/sas/SASHome`, `/usr/local/SASHome`, `/opt/sasinside/SASHome` and `/opt/SASHome`: `SASFoundation/9.4/sas`, then `SASFoundation/9.4/bin/sas_u8`
4. `sas` on the `PATH` of the server: the `PATH` of a command run over SSH, then the `PATH` of a login shell, which also reads profile files such as `~/.profile`

The Positron console banner shows the path it found ("Using SAS at ... on the server."). The extension looks once per server and Positron window; **Developer: Reload Window** makes it look again. Background jobs of the profile use the same path, and **SAS: Export saspy Configuration** writes it into the saspy configuration as `saspath`: the profile's `saspath`, else the path found on the server (the export looks on the server itself if no session has yet). Only if the server can't be reached or has no SAS does the file say `'sas'`, to be replaced by hand.

If SAS is somewhere else, or you want another launcher than the first one found (such as `bin/sas_en`), set `saspath`. If none of these places has SAS, the session doesn't start, and the message lists the places the extension looked.

For a server on Windows, `saspath` isn't needed either, but set `"platform": "windows"`: without it, a profile without a Windows-style `saspath` is taken to be for a UNIX or Linux server. See [SAS 9.4 on Windows](#sas-94-on-windows).

## Authenticating to a SAS Server

The extension will attempt to authenticate to the SAS Server over ssh using the auth methods specified in the SSH Server configuration defined on the SAS Server. The extension currently supports using the SSH auth methods listed below:

- [Publickey](#publickey)
- [Password](#password)
- [Keyboard Interactive](#keyboard-interactive)

### Publickey

#### A Key Without a Passphrase

A key without a passphrase lets the extension sign in without asking anything. Anyone who can read the private key file can sign in as you, so keep it readable only by you. If your site requires passphrases, use the [SSH agent](#ssh-agent) instead.

1. On the machine where Positron runs (in Posit Workbench, in a terminal of your session), create an ECDSA key without a passphrase (`-N ""`):

   ```sh
   ssh-keygen -t ecdsa -b 521 -N "" -f ~/.ssh/id_ecdsa -C "positron-sas"
   ```

   This writes the private key `~/.ssh/id_ecdsa` and the public key `~/.ssh/id_ecdsa.pub`.

2. Add the public key to your account on the SAS server. `ssh-copy-id` does it in one step, and asks for your password on the server once:

   ```sh
   ssh-copy-id -i ~/.ssh/id_ecdsa.pub username@sas.example.com
   ```

   The first connection to a server asks you to confirm its host key. To accept the key of a server you haven't connected to before without that question, add `-o StrictHostKeyChecking=accept-new` to `ssh-copy-id` and `ssh`. Unlike `StrictHostKeyChecking=no`, it still refuses a server whose key has changed. The extension itself doesn't check host keys, so this question never comes up in Positron.

   Without `ssh-copy-id`, for example from Windows PowerShell, send the key yourself:

   ```powershell
   type $env:USERPROFILE\.ssh\id_ecdsa.pub | ssh username@sas.example.com "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
   ```

   If your home directory is shared between this machine and the SAS server, for example over NFS between Posit Workbench and the SAS server, the server already sees your key files. Add the public key to `authorized_keys` directly:

   ```sh
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   cat ~/.ssh/id_ecdsa.pub >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys
   ```

   The SSH server ignores `authorized_keys` if your home directory, `~/.ssh` or the file can be written by other users, so keep those permissions.

3. Check that you can sign in without a password. This prints the server's name:

   ```sh
   ssh -i ~/.ssh/id_ecdsa username@sas.example.com hostname
   ```

4. The extension finds `~/.ssh/id_ecdsa` by itself, so the profile needs no key setting:

   ```json
   "linux-sas": {
       "connectionType": "ssh",
       "host": "sas.example.com"
   }
   ```

   For a key file with another name or in another folder, set `privateKeyFilePath` to its full path, for example `"/home/username/.ssh/sas_key"`.

If the extension still asks for a password, the SAS console says why before the prompt: there was no key to try, a key file was skipped (for example, a key type the extension can't read), or the server didn't accept the key.

Ed25519 keys (`ssh-keygen -t ed25519`) work the same way. Use ECDSA or RSA if your SSH server doesn't accept Ed25519, as with older FIPS-mode servers.

#### SSH Agent

When using publickey SSH authentication, The extension can be configured to use keys defined in the SSH Agent. The socket defined in the environment variable `SSH_AUTH_SOCK` is used to communicate with ssh-agent to authenticate the SSH session. The private key must be registered with the ssh-agent when using this method. The steps for configuring SSH follow. Follow the steps below to complete the setup.

##### Windows

1. Enable OpenSSH for Windows using these [instructions](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse?tabs=gui).

2. [Create an environment variable](https://phoenixnap.com/kb/windows-set-environment-variable) named SSH_AUTH_SOCK with value `//./pipe/openssh-ssh-agent`
   (Windows uses a named pipe for the auth sock).

   **Note**: An attempt to create the varible using Powershell command line did not register; suggest using these GUI instructions.

3. Ensure that the ssh-agent service is running and set the Startup type to Automatic using [these instructions](https://dev.to/aka_anoop/how-to-enable-openssh-agent-to-access-your-github-repositories-on-windows-powershell-1ab8)

4. [Generate ed25519 keys](https://medium.com/risan/upgrade-your-ssh-key-to-ed25519-c6e8d60d3c54) with the following command (email address is not binding; you can use any email address):

```sh
ssh-keygen -o -a 100 -t ed25519 -f ~/.ssh/id_ed25519 -C "youremail@company.com"
```

5. You are prompted to enter additional information. If you did not enter a path, a default path is provided for you. You can also specify a passphrase. If you do not specify a passphrase, your key is not password-protected. Press Enter to accept the default value for each prompt.
   - Enter a file in which to save the key (/c/Users/you/.ssh/id_ed25519):[Press enter]
   - Enter passphrase (empty for no passphrase): [Type a passphrase]
   - Enter same passphrase again: [Type passphrase again]

6. Define an entry in ~/.ssh/config using the following format:

```
Host host.machine.name
    AddKeysToAgent yes
    IdentityFile /path/to/private/key/with/passphrase
```

Note: if ~/.ssh/config does not exist, run the following Powershell command to create it: `Out-File -FilePath config`

7. Add the private key to ssh-agent: ssh-add /path/to/private/key/with/passphrase

8. In Positron, define a connection profile (see detailed instructions in the [Add New Connection Profile](./index.md#add-new-connection-profile) section). The connection for the remote server is stored in the settings.json file.

```json
"ssh_test": {
    "connectionType": "ssh",
    "host": "host.machine.name",
    "username": "username"
}
```

Note: without `saspath`, the extension [finds SAS on the server](#finding-sas-on-the-server). To choose the launcher yourself, set `saspath`, for example to `/opt/sasinside/SASHome/SASFoundation/9.4/bin/sas_u8`, the UTF-8 launcher. Any launcher works, such as the site's `sas` script in `SASFoundation/9.4` or `bin/sas_en`: the extension detects the session encoding (see [Session Encoding](./sas9stdio.md#session-encoding)). Check with your SAS administrator for the exact path.

9. Add the public part of the keypair to the SAS server. Add the contents of the key file to the ~/.ssh/authorized_keys file.

##### Mac

1. Start ssh-agent in the background:

```sh
eval "$(ssh-agent -s)"
```

2. Ensure that SSH_AUTH_SOCK has a value

```sh
echo $SSH_AUTH_SOCK
```

3. Define an entry in $HOME/.ssh/config of the form:

```
Host host.machine.name
  AddKeysToAgent yes
  UseKeychain yes
  IdentityFile /path/to/private/key/with/passphrase
```

4. Add the private key to ssh-agent: ssh-add /path/to/private/key/with/passphrase

5. Define a connection profile in settings.json for a remote server (see detailed instructions in the [Add New Connection Profile](./index.md#add-new-connection-profile) section):

```json
"ssh_test": {
    "connectionType": "ssh",
    "host": "host.machine.name",
    "username": "username"
}
```

6. Add the public part of the keypair to the SAS server. Add the contents of the key file to the ~/.ssh/authorized_keys file.

#### Private Key File Path

A private key can optionally be specified in the `privateKeyFilePath` field in the connection profile for SAS 9.4 (remote - SSH). This is useful for auth setups where the SSH Agent cannot be used, with a key file that isn't one of the default `~/.ssh/id_ed25519`, `~/.ssh/id_ecdsa` and `~/.ssh/id_rsa`. With `privateKeyFilePath`, the extension uses only that key, not the agent or the default key files. If a private key file contains a passphrase, the user will be prompted to enter it during each Session creation for which it is used.

```json
"ssh_test": {
    "connectionType": "ssh",
    "host": "host.machine.name",
    "username": "username",
    "privateKeyFilePath": "/path/to/privatekey/file"
}
```

### Password

Enter the password using the secure input prompt during each Session creation. To authenticate without using a password, configure the extension using one of the Publickey setups.

### Keyboard Interactive

Enter the response to each question using the secure input prompts during each Session creation.

## Interrupting Running Code

An SSH session to SAS on UNIX or Linux cannot cancel code that is running. (With [SAS 9.4 on Windows](#sas-94-on-windows), interrupting cancels the run.) In Positron, when you interrupt the console, SAS keeps running the code and the console stays busy until it finishes. A message offers to restart the session instead, which ends the SAS session. Restarting loses the session's WORK tables, macro variables, and librefs.

## When the Connection Drops

On UNIX and Linux, SAS runs inside the SSH connection when the profile sets `"persistent": false`, so SAS ends when the connection closes, for example after a network outage or when the server drops an idle connection. Code that was running when the connection closed fails with "The connection to the SAS server closed, and SAS ended with it", and so does any later run. Restart the session to start a new SAS session; the old session's WORK tables, macro variables, and librefs are gone.

By default (`"persistent": true`), SAS keeps running on the server instead; see below.

### Keeping the SAS Session When the Connection Drops

By default, or with `"persistent": true`, SAS runs on the server detached from the SSH connection. The SAS session then survives a dropped connection and a reload of the Positron window, and keeps its WORK tables, macro variables, and librefs:

- **The connection drops.** The console shows "The connection to *host* was lost. SAS keeps running there. Reconnecting...", and the extension connects again, for about 11 minutes. Code that was running goes on running in SAS, and its log appears once the connection is back, from where it stopped. Code you run meanwhile is sent once connected.
- **The Positron window reloads** (**Developer: Reload Window**, or an extension update). The SAS console reattaches to its SAS session on the server. If SAS is still running code from before, new code waits until that code has finished. If the SAS session has ended, for example because it was idle longer than `persistentIdleTimeout` or you opened a new Workbench session after it ended, Positron doesn't bring the old console back; you get a new console and SAS session. This check never asks for a password or a passphrase. With a profile that needs one, the console comes back first and starts a new SAS session, saying that the old one has ended.
- **Positron is closed.** SAS keeps running on the server, until the idle timeout. The next time, Positron starts a new SAS console; to go back to the old SAS session, use **SAS: Attach to SAS Session...**.
- **SAS: Attach to SAS Session...** (Command Palette) lists the SAS sessions of a persistent profile on its server: when each started, from which machine, and whether it is still running. Choose one to attach a new console to it (from another Positron window or machine, for example), to end it, or to remove the files of one that has ended. A session can have one console attached at a time: attaching another console detaches the first, which then says so.

Restarting the console, or ending it, ends the SAS session on the server. A session with no client connected for `persistentIdleTimeout` minutes (120 by default) ends by itself; set it to 0 to keep sessions until you end them.

```json
{
  "profiles": {
    "linux-sas": {
      "connectionType": "ssh",
      "host": "sas.example.com",
      "persistentIdleTimeout": 120
    }
  }
}
```

How it works: each session has a folder on the server, `~/.positron-sas/sessions/<id>/`, readable only by you. SAS reads its input from a named pipe there and writes its log and output to a file, `out.log`, and the extension follows that file from the last position it read. The server needs a POSIX `sh` with `mkfifo`, `tail`, `nohup`, and preferably `setsid`, as UNIX and Linux systems have. Interrupting running code is not supported, as without `persistent`.

## SAS 9.4 on Windows

SAS on Windows can't run in interactive line mode: it has no `-stdio` option, and `-nodms` isn't valid there. So for a server on Windows, the extension runs a PowerShell script on the server over SSH instead of starting `sas.exe` directly. The script starts a SAS session through SAS Integration Technologies, as the [SAS 9.4 (local)](./sas9local.md) connection does on a Windows desktop. Positron can run on Linux, macOS or Windows.

The SAS session keeps its WORK tables, macro variables and librefs between runs. The log, ODS results, interrupting a run (with **Interrupt** in the Positron console) and the **Libraries** and **Server Files** views work as with a local connection.

### Requirements on the server

- The OpenSSH server for Windows. See [Get started with OpenSSH for Windows](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse).
- Windows PowerShell 5.1, which comes with Windows Server 2016 and later.
- SAS 9.4 with the SAS Integration Technologies client, which the SAS installation for Windows normally includes. The script looks for `SASInterop.dll` in the location the SAS installation records in the registry, and in `C:\Program Files\SASHome\x86\Integration Technologies`. If it's somewhere else, set `interopLibraryFolderPath` to the folder on the server.

For key authentication, add your public key to `C:\Users\<username>\.ssh\authorized_keys` on the server. For an account in the Administrators group, Windows OpenSSH reads `C:\ProgramData\ssh\administrators_authorized_keys` instead.

### Profile

Set `"platform": "windows"` for a server on Windows. The SAS session starts through SAS Integration Technologies, so `saspath` isn't needed. A `saspath` that looks like a Windows path, with a drive letter, a backslash or a `.exe` ending, also makes the extension treat the server as Windows, as in profiles from before `platform` existed.

```json
"sas-windows": {
    "connectionType": "ssh",
    "host": "sasserver.example.com",
    "username": "username",
    "platform": "windows",
    "privateKeyFilePath": "/home/username/.ssh/id_ed25519"
}
```

| Name                       | Description                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`                 | `"windows"` or `"unix"`. Overrides the detection from `saspath`.                                                                                              |
| `windowsProtocol`          | `"com"` (default) starts SAS as the SSH user. `"iom"` connects to the SAS object spawner on the server and asks for your password.                            |
| `iomPort`                  | The object spawner port, for `"iom"`. The default is 8591.                                                                                                    |
| `interopLibraryFolderPath` | The folder on the server with `SASInterop.dll`, if the script doesn't find it.                                                                                |
| `sasOptions`               | SAS system options, set after SAS starts. Options that only work when SAS starts, such as `-nosplash`, `-memsize` or `-encoding`, are ignored with a warning. |

### COM or IOM

The script can start SAS in two ways, set with `windowsProtocol`:

|                   | `"com"` (default)                                                                            | `"iom"`                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| How SAS starts    | The script starts `sas.exe` on the server through COM, as the SSH user                       | The script asks the SAS object spawner on the server for a workspace server session |
| Needs on Windows  | A DCOM permission for SSH logins to start SAS (see below)                                    | A SAS object spawner, as in a SAS 9.4 server deployment                             |
| Password          | Not asked                                                                                    | Asked when the session starts, for the spawner                                      |
| Network shares    | Only with SSH password authentication (see [When SAS doesn't start](#when-sas-doesnt-start)) | Yes: the spawner signs you in with your password                                    |
| SAS configuration | The SAS Foundation configuration (`sasv9.cfg`) and its autoexec                              | The workspace server's configuration and autoexec, as SAS Enterprise Guide uses     |

#### The DCOM permission COM needs

Windows only lets a user start a COM server, such as SAS, if the server's launch permissions allow it. An SSH login is a network logon: Windows puts it in the `NT AUTHORITY\NETWORK` group, not in `NT AUTHORITY\INTERACTIVE` as a desktop or Remote Desktop login. The default launch permissions allow Administrators, `INTERACTIVE` and `SYSTEM`, so the same user who can start SAS at the desktop gets `Access is denied` (`0x80070005`) over SSH. The probe script reports this as a failed COM test.

A Windows administrator can allow it for the users who need it:

1. On the SAS server, run `dcomcnfg` to open **Component Services**.
2. Go to **Component Services** > **Computers** > **My Computer** > **DCOM Config**. Find the SAS workspace server, whose application ID or class ID is `{440196D4-90F0-11D0-9F41-00A024BB830C}`. It runs `sas.exe -objectserver`.
3. Open its **Properties**, and on the **Security** tab, under **Launch and Activation Permissions**, choose **Customize** and **Edit**.
4. Add the users, or better a group of SAS users, and allow **Local Launch** and **Local Activation**.

If the SAS entry has no permissions of its own, it uses the computer's defaults: those are under **My Computer** > **Properties** > **COM Security** > **Launch and Activation Permissions** > **Edit Default**. Changing the SAS entry, rather than the defaults, affects SAS only. The machine-wide limits (**Edit Limits**) allow local launch and activation for everyone by default, so they normally need no change.

Then run the probe script again: the COM test reports `Ok: True`.

If the administrator would rather not change DCOM permissions, and the server runs a SAS object spawner (the probe reports whether `localhost:8591` accepts connections), set `"windowsProtocol": "iom"` instead.

### Check the server

The probe script [`ssh-windows-probe.ps1`](https://github.com/posit-dev/positron-sas-extension/blob/main/doc/scripts/ssh-windows-probe.ps1) checks what the connection needs on the server: PowerShell, the SAS Integration Technologies client, the SAS COM registration, a test SAS session over COM, the SAS object spawner, whether [background jobs](../../Features/backgroundJobs.md#background-jobs-without-sas-viya) can keep running after the SSH login ends, and, if you set `$ProbeNetworkPath` at the top of the script, a network share. It changes nothing on the server except for a small file in `%TEMP%`, which the next run deletes. Run it from the machine where Positron runs, with the same SSH user and key as your connection profile, the same way the extension runs its own script:

```sh
ssh -i ~/.ssh/id_ed25519 username@sasserver.example.com \
  'cmd /d /c "chcp 65001 >NUL & powershell.exe -NonInteractive -NoProfile -Command -"' \
  < ssh-windows-probe.ps1 > probe-report.txt 2>&1
```

For background jobs, run it a second time a minute later: the first run leaves a process that writes the file in `%TEMP%` after the SSH login has ended, and the second run reports whether it did.

The report ends with a summary of what works and what to change in the profile. It contains your user name, the host name and SAS paths, so read it before you share it.

### When SAS doesn't start

- **Access denied when SAS starts (`"com"`)**: Windows doesn't let SSH logins start SAS through COM by default. Ask your Windows administrator for [the DCOM permission](#the-dcom-permission-com-needs), or set `"windowsProtocol": "iom"` if the server runs a SAS object spawner.
- **Network shares**: with key or SSH agent authentication, Windows gives the SSH login no network credentials, so SAS can't read files on `\\server\share` paths. Use password authentication, or `"windowsProtocol": "iom"`, where the object spawner signs you in with your password.
- **`Unable to load required libraries`**: the script didn't find `SASInterop.dll`. Set `interopLibraryFolderPath`.
