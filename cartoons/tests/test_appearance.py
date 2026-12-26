from django.contrib.auth.models import Permission, User
from django.db import IntegrityError, transaction
from django.test import Client, TestCase
from django.urls import reverse

from cartoons.models import Cartoon, Comment, UserPreference


class AppearanceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.alice = User.objects.create_user('alice', password='x')
        cls.bob = User.objects.create_user('bob', password='x')
        cls.staff = User.objects.create_user(
            'staff', password='x', is_staff=True)
        cls.root = User.objects.create_superuser(
            'root', 'root@example.com', 'x')
        cls.cartoon = Cartoon.objects.create(title='Snow', author=cls.alice)
        cls.other = Cartoon.objects.create(title='Other', author=cls.bob)
        cls.comment = Comment.objects.create(
            cartoon=cls.other, author=cls.alice, text='Hello')

    def pref(self, user=None):
        return UserPreference.objects.get_or_create(
            user=user or self.alice)[0]

    def grant(self, theme='1', badge='1'):
        self.client.force_login(self.root)
        return self.client.post(
            reverse('manage_appearance', args=[self.alice.username]),
            {'scary_theme_allowed': theme, 'pumpkin_badge_allowed': badge})

    def choose(self, theme='scary', badge='pumpkin', **extra):
        return self.client.post(reverse('update_appearance'), {
            'theme': theme, 'badge': badge, **extra})

    def activate(self):
        self.assertEqual(self.grant().status_code, 302)
        self.client.force_login(self.alice)
        self.assertEqual(self.choose().status_code, 302)

    def test_default_and_available_options(self):
        self.client.force_login(self.alice)
        url = reverse('account_settings') + '?tab=appearance'
        page = self.client.get(url)
        self.assertContains(page, 'value="default"')
        self.assertContains(page, 'value="none"')
        self.assertNotContains(page, 'value="scary"')
        self.assertNotContains(page, 'value="pumpkin"')
        self.grant()
        self.client.force_login(self.alice)
        page = self.client.get(url)
        self.assertContains(page, 'value="scary"')
        self.assertContains(page, 'value="pumpkin"')
        self.assertEqual(self.pref().effective_theme, 'default')
        self.assertFalse(self.pref().has_pumpkin_badge)

    def test_only_superuser_can_grant_or_revoke(self):
        url = reverse('manage_appearance', args=['alice'])
        data = {'scary_theme_allowed': '1', 'pumpkin_badge_allowed': '1',
                'is_superuser': '1'}
        for user in (None, self.alice, self.bob, self.staff):
            self.client.logout()
            if user:
                self.client.force_login(user)
            self.assertEqual(self.client.post(url, data).status_code, 403)
        self.assertFalse(self.pref().scary_theme_allowed)
        self.assertFalse(self.pref().pumpkin_badge_allowed)
        self.client.force_login(self.root)
        self.assertEqual(self.client.get(url).status_code, 405)
        self.assertEqual(self.client.post(url, {}).status_code, 403)

    def test_no_forged_selection_or_target(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.choose(
            scary_theme_allowed='1', pumpkin_badge_allowed='1',
            is_superuser='1').status_code, 403)
        self.assertEqual(self.choose('evil', 'none').status_code, 403)
        self.assertEqual(self.choose('default', 'evil').status_code, 403)
        self.assertEqual(self.choose('default', 'none', user=self.bob.pk,
                                     scary_theme_allowed='1').status_code, 302)
        self.assertFalse(self.pref().scary_theme_allowed)
        self.assertFalse(self.pref(self.bob).scary_theme_allowed)

    def test_csrf_required_for_both_actions(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.root)
        self.assertEqual(client.post(
            reverse('manage_appearance', args=['alice']),
            {'scary_theme_allowed': '1', 'pumpkin_badge_allowed': '1'}
        ).status_code, 403)
        client.force_login(self.alice)
        self.assertEqual(client.post(reverse('update_appearance'), {
            'theme': 'default', 'badge': 'none'}).status_code, 403)

    def test_theme_follows_page_owner_not_viewer(self):
        self.activate()
        self.client.force_login(self.bob)
        self.assertContains(self.client.get(reverse('user_profile',
                            args=['alice'])), 'data-site-theme="scary"')
        detail = self.client.get(reverse('detail', args=[self.cartoon.pk]))
        self.assertContains(detail, 'data-site-theme="scary"')
        self.assertContains(detail, 'Logo-halloween.png')
        self.assertContains(detail, 'Шёпот из склепа')
        self.assertNotContains(detail, 'css/winter.css')
        self.assertContains(self.client.get(reverse('detail',
                            args=[self.other.pk])), 'data-site-theme="default"')
        self.client.force_login(self.alice)
        self.assertContains(self.client.get(reverse('index')),
                            'data-site-theme="default"')
        for url in (reverse('editor_create'),
                    reverse('editor_edit', args=[self.cartoon.pk])):
            resp = self.client.get(url)
            self.assertContains(resp, 'data-site-theme="scary"')
            self.assertContains(resp, 'data-color="#ff7518"')
            self.assertContains(resp, 'Выпустить в ночь')
        self.client.logout()
        self.assertContains(self.client.get(reverse('editor_create')),
                            'data-color="#81d9ff"')

    def test_editor_theme_scope_and_access(self):
        create = reverse("editor_create")
        endpoint = reverse("editor_theme")
        self.assertNotContains(self.client.get(create), 'id="editor-theme"')
        self.client.force_login(self.alice)
        self.assertNotContains(self.client.get(create), 'id="editor-theme"')
        self.assertEqual(self.client.post(endpoint, {"theme":"scary"}).status_code, 403)
        self.activate()
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get(endpoint).status_code, 405)
        self.assertEqual(self.client.post(endpoint, {"theme":"other"}).status_code, 400)
        csrf = Client(enforce_csrf_checks=True)
        csrf.force_login(self.alice)
        self.assertEqual(csrf.post(endpoint, {"theme":"default"}).status_code, 403)
        page = self.client.get(create)
        self.assertContains(page, 'id="editor-theme"')
        self.assertEqual(page.context["frame_backgrounds"], ["#000000"])
        self.assertEqual(self.client.post(endpoint, {"theme":"default"}).json()["theme"], "default")
        other = Client()
        other.force_login(self.alice)
        page = other.get(create)
        self.assertEqual(page.context["frame_backgrounds"], ["#ffffff"])
        self.assertEqual(page.context["editor_theme"], "default")
        self.assertEqual(self.pref().profile_theme, "scary")
        self.assertEqual(other.post(endpoint, {"theme":"site"}).json()["theme"], "scary")
        other.post(endpoint, {"theme":"scary"})
        self.grant(theme="0")
        self.assertEqual(self.pref().editor_theme, "site")
        self.assertNotContains(other.get(create), 'id="editor-theme"')

    def test_badge_in_previews_profile_and_comment_apis(self):
        self.activate()
        self.client.logout()
        for url in (reverse('user_profile', args=['alice']),
                    reverse('detail', args=[self.cartoon.pk]),
                    reverse('index'), reverse('search') + '?q=Snow'):
            self.assertContains(self.client.get(url),
                                '<span class="pumpkin-user">alice</span>')
        rec = self.client.get(reverse(
            'get_recommendations', args=[self.other.pk])).json()
        self.assertIn('<span class="pumpkin-user">alice</span>', rec['html'])
        for url in (reverse('get_comments', args=[self.other.pk]),
                    reverse('user_profile_comments', args=['alice'])):
            data = self.client.get(url).json()['comments']
            self.assertTrue(data[0]['author_badge'])

    def test_name_is_escaped(self):
        self.activate()
        UserPreference.objects.filter(user=self.alice).update(
            display_name='<img src=x>')
        response = self.client.get(reverse('index'))
        self.assertContains(response, '&lt;img src=x&gt;')
        self.assertNotContains(response, '<img src=x>')

    def test_revocation_disables_active_selection(self):
        self.activate()
        self.assertEqual(self.grant(theme='0', badge='0').status_code, 302)
        pref = self.pref()
        self.assertEqual(pref.profile_theme, 'default')
        self.assertEqual(pref.profile_badge, 'none')
        self.assertFalse(pref.scary_theme_allowed)
        self.assertFalse(pref.pumpkin_badge_allowed)
        self.client.force_login(self.alice)
        self.assertEqual(self.choose().status_code, 403)

    def test_independent_theme_and_badge(self):
        self.grant(theme='0', badge='1')
        self.client.force_login(self.alice)
        self.assertEqual(self.choose('default', 'pumpkin').status_code, 302)
        self.assertTrue(self.pref().has_pumpkin_badge)
        self.assertEqual(self.pref().effective_theme, 'default')
        self.assertEqual(self.choose('scary', 'pumpkin').status_code, 403)
        self.assertEqual(self.choose('default', 'none').status_code, 302)
        self.assertFalse(self.pref().has_pumpkin_badge)

    def test_database_rejects_ungranted_selection(self):
        pref = self.pref()
        with self.assertRaises(IntegrityError), transaction.atomic():
            UserPreference.objects.filter(pk=pref.pk).update(
                profile_theme='scary')
        with self.assertRaises(IntegrityError), transaction.atomic():
            UserPreference.objects.filter(pk=pref.pk).update(
                profile_badge='pumpkin')

    def test_access_ui_only_for_superuser(self):
        url = reverse('user_profile', args=['alice'])
        self.client.force_login(self.staff)
        self.assertNotContains(self.client.get(url), 'id="scary-access"')
        self.client.force_login(self.root)
        self.assertContains(self.client.get(url), 'id="scary-access"')

    def test_staff_cannot_promote_self_via_admin(self):
        self.staff.user_permissions.add(*Permission.objects.filter(
            content_type__app_label='auth', content_type__model='user',
            codename__in=['view_user', 'change_user']))
        self.client.force_login(self.staff)
        url = reverse('admin:auth_user_change', args=[self.staff.pk])
        resp = self.client.get(url)
        self.assertEqual(resp.status_code, 200)
        self.assertNotContains(resp, 'name="is_superuser"')
        result = self.client.post(url, {
            'username': 'staff', 'first_name': 'Changed',
            'is_superuser': 'on', 'is_staff': 'on',
            'is_active': 'on', 'date_joined_0': '2026-01-01',
            'date_joined_1': '00:00:00', '_save': 'Save'})
        self.assertEqual(result.status_code, 302)
        self.staff.refresh_from_db()
        self.assertEqual(self.staff.first_name, 'Changed')
        self.assertFalse(self.staff.is_superuser)
        self.assertEqual(self.client.post(reverse(
            'manage_appearance', args=['alice']), {
                'scary_theme_allowed': '1', 'pumpkin_badge_allowed': '1'
            }).status_code, 403)
