package main

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// User-scope DPAPI. Do not use CRYPTPROTECT_LOCAL_MACHINE or an interactive fallback.
type windowsAccount struct{}

func (windowsAccount) protect(data []byte) ([]byte, error)   { return dpapi(data, true) }
func (windowsAccount) unprotect(data []byte) ([]byte, error) { return dpapi(data, false) }

func dpapi(data []byte, protect bool) ([]byte, error) {
	if len(data) == 0 || len(data) > 16384 {
		return nil, errProfile
	}
	label := []byte("Agent Maturity Compass Preview profile 1")
	entropy := windows.DataBlob{Size: uint32(len(label)), Data: &label[0]}
	input := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var output windows.DataBlob
	var err error
	if protect {
		err = windows.CryptProtectData(&input, nil, &entropy, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	} else {
		err = windows.CryptUnprotectData(&input, nil, &entropy, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	}
	if err != nil || output.Data == nil {
		return nil, errProfile
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(output.Data)))
	value := unsafe.Slice(output.Data, output.Size)
	defer clear(value)
	return bytes.Clone(value), nil
}

// Personal application data can contain usernames, provider responses and receipts.
// Create the folder with only this user and the operating system on its inheritable ACL.
func privateFolder(path string) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	sid := user.User.Sid
	sddl := "O:" + sid.String() + "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + sid.String() + ")"
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return err
	}
	attr := windows.SecurityAttributes{SecurityDescriptor: sd}
	attr.Length = uint32(unsafe.Sizeof(attr))
	if err = windows.CreateDirectory(name, &attr); err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return err
	}
	attrs, err := windows.GetFileAttributes(name)
	if err != nil || attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || attrs&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return errProfile
	}
	current, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := current.Owner()
	if err != nil || owner == nil || !owner.Equals(sid) {
		return errProfile
	}
	control, _, err := current.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		return errProfile
	}
	acl, _, err := current.DACL()
	if err != nil || acl == nil || acl.AceCount != 2 {
		return errProfile
	}
	var system, personal bool
	for i := uint32(0); i < 2; i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, i, &ace) != nil || ace == nil || ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE ||
			ace.Header.AceFlags != (windows.OBJECT_INHERIT_ACE|windows.CONTAINER_INHERIT_ACE) {
			return errProfile
		}
		entry := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !entry.IsValid() {
			return errProfile
		}
		personal = personal || entry.Equals(sid)
		system = system || entry.IsWellKnown(windows.WinLocalSystemSid)
	}
	if !personal || !system {
		return errProfile
	}
	return nil
}

func lockProfile(folder string) (*os.File, error) {
	file := filepath.Join(folder, "running.lock")
	if info, err := os.Lstat(file); !os.IsNotExist(err) && (err != nil || !info.Mode().IsRegular()) {
		return nil, errProfile
	}
	lock, err := os.OpenFile(file, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	err = windows.LockFileEx(windows.Handle(lock.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
	if err != nil {
		lock.Close()
		return nil, err
	}
	return lock, nil
}

func childEnvironment(engine, folder string) ([]string, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, err
	}
	root, err := windows.GetSystemWindowsDirectory()
	if err != nil {
		return nil, err
	}
	profile, err := windows.KnownFolderPath(windows.FOLDERID_Profile, 0)
	if err != nil {
		return nil, err
	}
	temp := filepath.Join(folder, "temp")
	if err = os.Mkdir(temp, 0700); err != nil && !os.IsExist(err) {
		return nil, err
	}
	if !isDir(temp) {
		return nil, errProfile
	}
	return []string{"SystemRoot=" + root, "WINDIR=" + root, "USERPROFILE=" + profile, "HOME=" + profile,
		"TEMP=" + temp, "TMP=" + temp, "LOCALAPPDATA=" + filepath.Dir(folder), "APPDATA=" + folder,
		"PATH=" + system + ";" + filepath.Join(engine, "runtime", "bin")}, nil
}

func sessionJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	var config windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	config.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&config)), uint32(unsafe.Sizeof(config)))
	if err != nil {
		windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func launchStudio(ctx context.Context, engine, folder string, notify func(event)) string {
	env, err := childEnvironment(engine, folder)
	if err != nil {
		return "profile"
	}
	job, err := sessionJob()
	if err != nil {
		return "isolate"
	}
	defer windows.CloseHandle(job)
	p, err := loadProfile(folder, windowsAccount{})
	if err != nil {
		return "profile"
	}
	bin := filepath.Join(engine, "runtime", "bin")
	cmd := exec.Command(filepath.Join(bin, "node.exe"), "--no-global-search-paths", filepath.Join(engine, "windowsSession.mjs"), folder)
	cmd.Env = env
	cmd.Dir = bin
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	attach := func(child *os.Process) error {
		proc, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(child.Pid))
		if err != nil {
			return err
		}
		defer windows.CloseHandle(proc)
		return windows.AssignProcessToJobObject(job, proc)
	}
	return serveSession(ctx, cmd, p, attach, notify, 4*time.Minute)
}
