# Show an auditor

Somebody asks what your agent did and who allowed it. This page takes you from the records in your folder to one file that the other person can check without your computer.

## 1. Check the records yourself

Type `amc down` in the folder, so that no chat is open. Then:

```sh
amc trust pin-monitor     # once: say yes to the key that signs the records here
amc session check         # check your newest chat
AMC_VAULT_PASSPHRASE_FILE=.amc/local-vault-passphrase amc verify   # check the whole folder
```

The last line is for a folder that AMC set up by itself. In a folder with a passphrase of your own, name the file that holds it. [Check your records](CHECK_RECORDS.md) explains each answer. Start AMC again with `amc up`.

## 2. Make the file

Sign in as an owner on the computer that runs AMC.

1. Open **Evidence** and choose **Make a case file**.
2. Choose one agent or the whole workspace.
3. Press **Look at it first**. Read the names, the results and **Missing**. AMC lists there what it could not check.
4. Tick **I read what goes out**.
5. Choose **Make the file** for a copy on this computer. **Ask to send it outside** asks two other people first.

In a terminal:

```sh
AMC_VAULT_PASSPHRASE_FILE=.amc/local-vault-passphrase amc audit binder create --scope workspace --out case.amcaudit
```

It prints the name of the file and its **AMC2** code. AMC sends nothing. You hand the file over yourself.

## 3. Hand it over

Give the file one way and its **AMC2** code another way, for example by phone. Somebody who can replace both could fool the check.

The other person chooses **Check a file** under **Evidence**, or opens the offline checker in a browser without the internet. [Check a case file offline](START_HERE.md#check-a-case-file-offline) has the steps for them.

## When only one result is asked for

An auditor with an account can ask for one control instead of a whole report. Two people agree before AMC saves the file. [Share selected evidence](EVIDENCE_REQUESTS.md) has the steps.

## What the file can tell, and what it cannot

- It shows which key signed the records and whether somebody changed them since.
- It shows what AMC saw. A program that AMC only watches reports its own steps.
- It does not show that an answer was right, or that a law was met. People decide that.
- A level that you answered yourself is marked as your own word.

## Read on

- [Check your records](CHECK_RECORDS.md)
- [What the evidence is worth](EVIDENCE_TRUST.md)
- [What a case file holds](AUDIT_BINDER.md)
- [The checker as a program of its own](STANDALONE_VERIFIER.md)
- [Frameworks and laws](COMPLIANCE.md)
