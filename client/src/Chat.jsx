import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

const saved = () => { try { return JSON.parse(localStorage.getItem("user")); } catch { return null; } };

export default function Chat() {
  const [user, setUser] = useState(saved);
  const [messages, setMessages] = useState([]);
  const [reply, setReply] = useState(null);
  const [text, setText] = useState("");
  const [form, setForm] = useState({ username: "", password: "" });
  const [error, setError] = useState("");
  const socket = useRef();
  const end = useRef();

  useEffect(() => {
    const s = io({ auth: { token: user?.token } });
    s.on("history", setMessages);
    s.on("message", (m) => setMessages((all) => [...all.slice(-199), m]));
    s.on("deleted", (id) => setMessages((all) => all.filter((m) => m._id !== id)));
    socket.current = s;
    return () => s.disconnect();
  }, [user]);
  useEffect(() => { end.current?.parentNode.scrollTo(0, end.current.parentNode.scrollHeight); }, [messages]);

  const signIn = async (action) => {
    setError("");
    try {
      const res = await fetch(`/api/auth/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      const data = await res.json();
      if (!res.ok) return setError(data.error);
      localStorage.setItem("user", JSON.stringify(data));
      setUser(data);
    } catch { setError("Cannot reach the server."); }
  };
  const send = (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    socket.current.emit("send", { text, replyTo: reply?._id });
    setText(""); setReply(null);
  };
  const logout = () => { localStorage.removeItem("user"); setUser(null); };

  return (
    <aside>
      <h2>Fan group chat {user && <button onClick={logout}>Sign out ({user.username})</button>}</h2>
      <div className="messages">
        {!messages.length && <small>No messages yet. Start the chat.</small>}
        {messages.map((m) => (
          <div key={m._id} className={m.user === user?.username ? "msg me" : "msg"}>
            <b>{m.user}</b>
            {m.replyTo?.user && <blockquote>{m.replyTo.user}: {m.replyTo.text}</blockquote>}
            {m.text}
            <div>
              <small>{new Date(m.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</small>
              {user && <button onClick={() => setReply(m)}>Reply</button>}
              {user?.role === "admin" && <button onClick={() => socket.current.emit("delete", m._id)}>Delete</button>}
            </div>
          </div>
        ))}
        <span ref={end} />
      </div>
      {user ? (
        <form onSubmit={send}>
          {reply && <small>Replying to {reply.user} <button type="button" onClick={() => setReply(null)}>Cancel</button></small>}
          <input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Type a message" />
          <button>Send</button>
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); signIn("login"); }}>
          <small>Sign in to comment and reply.</small>
          <input placeholder="Username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <input type="password" placeholder="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          <button>Sign in</button>
          <button type="button" onClick={() => signIn("register")}>Create account</button>
          <small>{error}</small>
        </form>
      )}
    </aside>
  );
}
