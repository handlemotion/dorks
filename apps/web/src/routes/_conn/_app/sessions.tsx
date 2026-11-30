import { createFileRoute } from '@tanstack/react-router'
import { SessionsPage } from '../../../components/SessionsPage'

export const Route = createFileRoute('/_conn/_app/sessions')({ component: SessionsPage })
