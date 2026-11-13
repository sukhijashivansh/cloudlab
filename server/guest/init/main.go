// cloudlab-init runs inside lab instances. Their PID 1 is a placeholder that never reaps
// children, so daemons that exit (nginx workers on restart, for example) linger as zombies
// and init scripts waiting for them to disappear time out.
//
// "cloudlab-init daemon" becomes a child subreaper and listens on a unix socket. Commands
// sent with "cloudlab-init run <cmd>" are executed as its children, so everything they
// spawn, including daemonized services, is re-parented to it and reaped properly.
package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const sock = "/run/cloudlab-init.sock"
const exitMarker = "\x00CLOUDLAB_EXIT:"

const prSetChildSubreaper = 36

var (
	mu      sync.Mutex
	waiters = map[int]chan int{}
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "daemon" {
		daemon()
		return
	}
	if len(os.Args) > 2 && os.Args[1] == "run" {
		os.Exit(client(strings.Join(os.Args[2:], " ")))
	}
	fmt.Fprintln(os.Stderr, "usage: cloudlab-init daemon | cloudlab-init run <command>")
	os.Exit(2)
}

func daemon() {
	if _, _, e := syscall.RawSyscall(syscall.SYS_PRCTL, prSetChildSubreaper, 1, 0); e != 0 {
		fmt.Fprintln(os.Stderr, "prctl:", e)
		os.Exit(1)
	}
	os.Remove(sock)
	l, err := net.Listen("unix", sock)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	go reap()
	for {
		c, err := l.Accept()
		if err != nil {
			continue
		}
		go serve(c)
	}
}

// reap collects every child and orphan; exit codes of commands we started go to their waiter.
func reap() {
	for {
		var ws syscall.WaitStatus
		pid, err := syscall.Wait4(-1, &ws, 0, nil)
		if err != nil {
			time.Sleep(200 * time.Millisecond)
			continue
		}
		mu.Lock()
		ch, ok := waiters[pid]
		delete(waiters, pid)
		mu.Unlock()
		if ok {
			ch <- ws.ExitStatus()
		}
	}
}

func serve(c net.Conn) {
	defer c.Close()
	line, err := bufio.NewReader(c).ReadString('\n')
	if err != nil {
		return
	}
	r, w, err := os.Pipe()
	if err != nil {
		return
	}
	null, _ := os.Open(os.DevNull)
	done := make(chan int, 1)
	// Hold the lock across fork so the reaper can't collect the child before it's registered.
	mu.Lock()
	pid, err := syscall.ForkExec("/bin/sh", []string{"sh", "-c", strings.TrimSpace(line)}, &syscall.ProcAttr{
		Env:   os.Environ(),
		Files: []uintptr{null.Fd(), w.Fd(), w.Fd()},
	})
	if err == nil {
		waiters[pid] = done
	}
	mu.Unlock()
	w.Close()
	null.Close()
	if err != nil {
		fmt.Fprintf(c, "%v\n%s127\n", err, exitMarker)
		return
	}
	// Daemons may inherit the pipe and keep it open, so stop copying once the command exits.
	copied := make(chan struct{})
	go func() { io.Copy(c, r); close(copied) }()
	code := <-done
	select {
	case <-copied:
	case <-time.After(150 * time.Millisecond):
	}
	r.Close()
	fmt.Fprintf(c, "%s%d\n", exitMarker, code)
}

func client(cmd string) int {
	c, err := net.Dial("unix", sock)
	if err != nil {
		// No daemon (e.g. very early in boot): run directly.
		p, err := os.StartProcess("/bin/sh", []string{"sh", "-c", cmd}, &os.ProcAttr{Files: []*os.File{os.Stdin, os.Stdout, os.Stderr}})
		if err != nil {
			return 127
		}
		st, _ := p.Wait()
		return st.ExitCode()
	}
	defer c.Close()
	fmt.Fprintln(c, cmd)
	out, _ := io.ReadAll(c)
	s := string(out)
	i := strings.LastIndex(s, exitMarker)
	if i < 0 {
		os.Stdout.WriteString(s)
		return 1
	}
	os.Stdout.WriteString(s[:i])
	code, _ := strconv.Atoi(strings.TrimSpace(s[i+len(exitMarker):]))
	return code
}
