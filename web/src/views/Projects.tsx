// Projects: the list (#/projects) and one project (#/projects/<root>).
import '../styles/projects.css'
import { useRoute } from '../lib/router'
import { ProjectDetail } from './projects/ProjectDetail'
import { ProjectList } from './projects/ProjectList'

export default function ProjectsView() {
  const route = useRoute()
  if (route.param) return <ProjectDetail key={route.param} root={route.param} />
  return <ProjectList />
}
