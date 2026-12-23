# Real-Time Collaborative Platform

Real-Time Collaborative Platform is a shared Markdown writing app where people can edit documents and chat in the same room.

## Features
- Live Markdown editing with concurrent changes merged automatically
- Room-based collaboration with participant presence, typing indicators, live cursors, and selection highlights
- Room chat with live message delivery and saved message history
- Shared document titles and content, automatically saved for each room
- Markdown preview, word count, and PDF export through the browser's print dialog
- Room links for inviting users

## Tech Stack
- JavaScript
- TypeScript
- C#
- HTML
- CSS
- React
- Vite
- Node.js
- ASP.NET Core
- Express.js
- Microsoft SQL Server
- Socket.IO
- Yjs

## How It Works
Yjs merges document edits, and Socket.IO syncs room presence, cursors, and chat. Documents and chat history are stored per room in Microsoft SQL Server; new participants receive the latest 100 messages. Rooms have no sign-in, so anyone with a room link can join.

## Getting Started

### Prerequisites
- Microsoft SQL Server
### Installation

1. Clone the repository and install backend dependencies from the project root:
```bash
git clone https://github.com/mohamedaradaib/Collaborative-Platform
cd Collaborative-Platform
npm install
```

2. Install frontend dependencies:
```bash
npm --prefix frontend install
```
### Run the Application

Open two terminals from the project root.

#### Start Microsoft SQL Server
```bash
docker compose up -d sqlserver
```
Set `DATABASE_URL` to a SQL Server connection string before starting a backend:
```bash
export DATABASE_URL="Server=<your-server>;Database=master;User Id=sa;Password=<your-password>;Encrypt=true;TrustServerCertificate=true"
```
#### Terminal 1: Start the backend
```bash
npm start
```

#### Terminal 2: Start the frontend
```bash
npm --prefix frontend run dev -- --host 0.0.0.0
```

## Live Demo

## Screenshots

## License
Distributed under the MIT License. See [LICENSE](./LICENSE) for more information.