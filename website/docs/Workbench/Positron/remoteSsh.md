---
sidebar_position: 3
---

# Remote SAS over SSH

Positron connects to a SAS 9.4 server, or to a standalone SAS Analytics Pro server, over SSH. SAS runs on that server, and the session sends code and receives the log and results.

The [SAS Analytics Pro demo video](../../videos.mdx#positron) shows this setup.

## What You Get

- SAS in the Positron console, with the [Positron SAS extension features](../../Features/positron.md) that work over SSH
- Code and data that stay on the SAS server
- No SAS installation or license in Workbench

## Requirements

- Any Workbench release with Positron sessions
- The Positron SAS extension
- A SAS 9.4 or SAS Analytics Pro host that Workbench sessions can reach over SSH, with a user account for each SAS user
- SSH key authentication from the session to the SAS host

## Set Up

1. Make sure that sessions can reach the SAS host on its SSH port.
2. Each user creates an SSH key in their home directory, for example `~/.ssh/id_ecdsa`, and adds the public key to their account on the SAS host. If home directories are shared between Workbench and the SAS host, adding the public key to `~/.ssh/authorized_keys` is enough. See [A Key Without a Passphrase](../../Configurations/Profiles/sas9ssh.md#a-key-without-a-passphrase) for the commands.

## Use It

Add a profile to the Positron settings:

```json
"SAS.connectionProfiles": {
  "activeProfile": "sas-server",
  "profiles": {
    "sas-server": {
      "connectionType": "ssh",
      "host": "sas.example.com"
    }
  }
}
```

The extension signs in with your Workbench user name and the key in `~/.ssh` (`id_ed25519`, `id_ecdsa` or `id_rsa`), connects on port 22, and finds SAS on the host, in the usual SAS 9.4 and SAS Analytics Pro install folders or on the `PATH`. Add `username`, `port`, `saspath` or `privateKeyFilePath` to the profile if yours differ. Then choose **SAS (sas-server)** in the interpreter picker. For all profile settings, see the [SSH connection profile](../../Configurations/Profiles/sas9ssh.md).

## Limitations

- The SAS server's file system and libraries are browsed through SAS code, not as files in Positron's Explorer.
- The console cannot interrupt a running submission. It stays busy until the code finishes, and a message offers to restart the session, which stops SAS on the server.
