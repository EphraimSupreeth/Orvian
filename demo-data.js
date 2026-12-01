// DEMO DATA ONLY. Temporary local fixtures for visual development.
// Not user data. Will be replaced by real data sources in later phases.
window.OrvianDemo = Object.freeze({
  isDemo: true,
  user: { name: 'Alex' },
  tasks: [
    { id: 1, title: 'Review project roadmap', done: false, priority: 'High' },
    { id: 2, title: 'Prepare weekly summary', done: false, priority: 'Medium' },
    { id: 3, title: 'Reply to design feedback', done: true, priority: 'Low' },
    { id: 4, title: 'Plan next sprint', done: false, priority: 'Medium' }
  ],
  events: [
    { id: 1, title: 'Team standup', time: '09:30', location: 'Room A' },
    { id: 2, title: 'Design review', time: '13:00', location: 'Online' },
    { id: 3, title: 'Focus block', time: '16:00', location: 'Home office' }
  ],
  habits: [
    { id: 1, name: 'Morning walk', streak: 6, doneToday: true },
    { id: 2, name: 'Read 20 minutes', streak: 3, doneToday: false },
    { id: 3, name: 'Drink water', streak: 11, doneToday: true }
  ],
  goals: [
    { id: 1, title: 'Launch Phase 1', progress: 65, target: 'Jun 30' },
    { id: 2, title: 'Read 12 books', progress: 40, target: 'Dec 31' },
    { id: 3, title: 'Run a 10K', progress: 80, target: 'Sep 15' }
  ],
  notes: [
    { id: 1, title: 'Ideas for onboarding', updated: 'Today', excerpt: 'Short checklist for first-run experience…' },
    { id: 2, title: 'Meeting notes: roadmap', updated: 'Yesterday', excerpt: 'Agreed on phase order and scope…' }
  ],
  activity: [
    { id: 1, text: 'Completed “Reply to design feedback”', when: '2h ago' },
    { id: 2, text: 'Added note “Ideas for onboarding”', when: 'Yesterday' },
    { id: 3, text: 'Logged habit “Drink water”', when: 'Yesterday' }
  ]
});
